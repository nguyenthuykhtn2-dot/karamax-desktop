// Karamax Studio — Native Adobe MediaCore Importer Plugin (.prm)
// Works natively in Adobe Premiere Pro, After Effects, and Media Encoder!
//
// Drag-and-drop any `.kmx` karaoke file directly into Premiere Pro / After Effects:
//   - Instant metadata open (<0.1ms) directly from the `.kmx` header
//   - Real-time 100% WYSIWYG transparent BGRA_4444_8u (Straight Alpha) frames
//     served by Karamax Frame Server (Skia + karaokeCanvasEngine.js) over Named Pipe
//   - Adaptive 1/1, 1/2, 1/4 resolution support for smooth timeline scrubbing
//   - Live Hot-Reload whenever the `.kmx` file is re-saved in Karamax Studio

#define NOMINMAX
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <shlwapi.h>

#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <mutex>
#include <string>
#include <vector>

#include "PrSDKImport.h"
#include "PrSDKEntry.h"
#include "PrSDKAlphaTypes.h"
#include "PrSDKPixelFormat.h"
#include "PrSDKPPixCreatorSuite.h"
#include "PrSDKPPixSuite.h"
#include "PrSDKPPixCacheSuite.h"
#include "PrSDKTimeSuite.h"
#include "PrSDKImageProcessingSuite.h"

#pragma comment(lib, "advapi32.lib")
#pragma comment(lib, "shlwapi.lib")

// FourCC 'KMX_'
static constexpr PrFourCC kKmxFileType = 0x4B4D585F; // 'KMX_'
static constexpr uint32_t kReqMagic    = 0x51524D4Bu; // 'KMRQ'
static constexpr uint32_t kResMagic    = 0x53524D4Bu; // 'KMRS'
static constexpr uint32_t kCmdRender   = 1u;
static constexpr uint32_t kCmdPing     = 2u;

static constexpr uint32_t kStatusOkBand  = 0u;
static constexpr uint32_t kStatusOkEmpty = 1u;

static const wchar_t* kPipeNameW = L"\\\\.\\pipe\\KaramaxFrameBridge_v1";

// ---------------------------------------------------------------------------
// UTF-16 <-> UTF-8 & Minimal Fast Header JSON Parser
// ---------------------------------------------------------------------------
static std::string WideToUtf8(const wchar_t* wstr) {
	if (!wstr || !wstr[0]) return {};
	int needed = WideCharToMultiByte(CP_UTF8, 0, wstr, -1, nullptr, 0, nullptr, nullptr);
	if (needed <= 1) return {};
	std::string out(static_cast<size_t>(needed - 1), '\0');
	WideCharToMultiByte(CP_UTF8, 0, wstr, -1, &out[0], needed, nullptr, nullptr);
	return out;
}

static uint64_t GetFileMtimeMsW(const wchar_t* pathW) {
	WIN32_FILE_ATTRIBUTE_DATA fad{};
	if (!GetFileAttributesExW(pathW, GetFileExInfoStandard, &fad)) return 0;
	ULARGE_INTEGER ui{};
	ui.LowPart = fad.ftLastWriteTime.dwLowDateTime;
	ui.HighPart = fad.ftLastWriteTime.dwHighDateTime;
	// Convert Windows 100ns ticks since 1601 to Unix epoch ms
	static constexpr uint64_t kEpochDiff100ns = 116444736000000000ULL;
	if (ui.QuadPart < kEpochDiff100ns) return 0;
	return (ui.QuadPart - kEpochDiff100ns) / 10000ULL;
}

static bool ExtractJsonNumber(const std::string& json, const char* key, double& outVal) {
	std::string needle = std::string("\"") + key + "\"";
	size_t pos = json.find(needle);
	if (pos == std::string::npos) return false;
	pos = json.find(':', pos + needle.size());
	if (pos == std::string::npos) return false;
	pos++;
	while (pos < json.size() && (json[pos] == ' ' || json[pos] == '\t' || json[pos] == '\r' || json[pos] == '\n')) {
		pos++;
	}
	if (pos >= json.size()) return false;
	char* endPtr = nullptr;
	double v = std::strtod(json.c_str() + pos, &endPtr);
	if (endPtr == json.c_str() + pos || !std::isfinite(v)) return false;
	outVal = v;
	return true;
}

struct KmxHeaderMeta {
	int32_t width = 1920;
	int32_t height = 1080;
	int32_t fps = 60;
	double durationSec = 10.0;
	bool valid = false;
};

static KmxHeaderMeta ParseKmxHeaderFromPath(const wchar_t* pathW) {
	KmxHeaderMeta meta{};
	HANDLE h = CreateFileW(
		pathW,
		GENERIC_READ,
		FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
		nullptr,
		OPEN_EXISTING,
		FILE_ATTRIBUTE_NORMAL,
		nullptr
	);
	if (h == INVALID_HANDLE_VALUE) return meta;

	// Read first 8 KB (magic + meta header are always in the first ~512 bytes)
	std::string head(8192, '\0');
	DWORD bytesRead = 0;
	BOOL ok = ReadFile(h, &head[0], static_cast<DWORD>(head.size()), &bytesRead, nullptr);
	CloseHandle(h);
	if (!ok || bytesRead < 16) return meta;
	head.resize(bytesRead);

	if (head.find("KARAMAX_KMX_V1") == std::string::npos && head.find("\"lyricsLines\"") == std::string::npos) {
		return meta;
	}

	double w = 1920.0, ht = 1080.0, f = 60.0, dur = 10.0;
	ExtractJsonNumber(head, "width", w);
	ExtractJsonNumber(head, "height", ht);
	ExtractJsonNumber(head, "fps", f);
	ExtractJsonNumber(head, "durationSec", dur);

	int32_t iw = static_cast<int32_t>(std::lround(w));
	int32_t ih = static_cast<int32_t>(std::lround(ht));
	int32_t ifps = static_cast<int32_t>(std::lround(f));

	meta.width = (iw >= 64 && iw <= 7680) ? (iw & ~1) : 1920;
	meta.height = (ih >= 64 && ih <= 4320) ? (ih & ~1) : 1080;
	meta.fps = (ifps == 24 || ifps == 25 || ifps == 30 || ifps == 50 || ifps == 60) ? ifps : 60;
	meta.durationSec = (dur > 0.25 && dur < 43200.0) ? dur : 10.0;
	meta.valid = true;
	return meta;
}

// ---------------------------------------------------------------------------
// Registry Config Lookup + Auto-Spawn of Karamax Frame Server
// ---------------------------------------------------------------------------
static std::wstring ReadRegString(HKEY root, const wchar_t* subKey, const wchar_t* valName) {
	HKEY hKey = nullptr;
	if (RegOpenKeyExW(root, subKey, 0, KEY_READ, &hKey) != ERROR_SUCCESS) return {};
	wchar_t buf[2048]{};
	DWORD bufBytes = sizeof(buf) - sizeof(wchar_t);
	DWORD type = 0;
	LONG rc = RegQueryValueExW(hKey, valName, nullptr, &type, reinterpret_cast<LPBYTE>(buf), &bufBytes);
	RegCloseKey(hKey);
	if (rc != ERROR_SUCCESS || (type != REG_SZ && type != REG_EXPAND_SZ)) return {};
	buf[bufBytes / sizeof(wchar_t)] = L'\0';
	return std::wstring(buf);
}

static void LogPrmFailure(const std::wstring& msg) {
	wchar_t tmpDir[MAX_PATH]{};
	DWORD n = GetTempPathW(MAX_PATH, tmpDir);
	if (n == 0 || n >= MAX_PATH) return;
	std::wstring logPath = std::wstring(tmpDir) + L"karamax_prm.log";
	HANDLE h = CreateFileW(logPath.c_str(), FILE_APPEND_DATA, FILE_SHARE_READ | FILE_SHARE_WRITE, nullptr, OPEN_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
	if (h == INVALID_HANDLE_VALUE) return;
	SYSTEMTIME st{};
	GetLocalTime(&st);
	wchar_t prefix[64]{};
	swprintf_s(prefix, L"[%04u-%02u-%02u %02u:%02u:%02u] ", st.wYear, st.wMonth, st.wDay, st.wHour, st.wMinute, st.wSecond);
	std::string utf8 = WideToUtf8((std::wstring(prefix) + msg + L"\r\n").c_str());
	DWORD written = 0;
	if (!utf8.empty()) {
		WriteFile(h, utf8.data(), static_cast<DWORD>(utf8.size()), &written, nullptr);
	}
	CloseHandle(h);
}

static std::wstring ResolveInstallDirWithServer() {
	auto checkDir = [](const std::wstring& dir) -> std::wstring {
		if (dir.empty()) return {};
		std::wstring script = dir + L"\\nle_bridge\\frame_server\\server.mjs";
		if (PathFileExistsW(script.c_str())) return dir;
		std::wstring unpacked = dir + L"\\resources\\app.asar.unpacked";
		script = unpacked + L"\\nle_bridge\\frame_server\\server.mjs";
		if (PathFileExistsW(script.c_str())) return unpacked;
		return {};
	};

	std::wstring d = checkDir(ReadRegString(HKEY_CURRENT_USER, L"Software\\KaramaxStudio", L"InstallDir"));
	if (!d.empty()) return d;
	d = checkDir(ReadRegString(HKEY_CURRENT_USER, L"Software\\Karamax", L"InstallDir"));
	if (!d.empty()) return d;
	d = checkDir(ReadRegString(HKEY_LOCAL_MACHINE, L"Software\\KaramaxStudio", L"InstallDir"));
	if (!d.empty()) return d;
	d = checkDir(ReadRegString(HKEY_LOCAL_MACHINE, L"Software\\Karamax", L"InstallDir"));
	if (!d.empty()) return d;

	wchar_t envDir[MAX_PATH]{};
	if (GetEnvironmentVariableW(L"LOCALAPPDATA", envDir, MAX_PATH) > 0) {
		d = checkDir(std::wstring(envDir) + L"\\Programs\\Karamax");
		if (!d.empty()) return d;
	}
	if (GetEnvironmentVariableW(L"ProgramFiles", envDir, MAX_PATH) > 0) {
		d = checkDir(std::wstring(envDir) + L"\\Karamax");
		if (!d.empty()) return d;
	}
	return {};
}

static bool TryStartFrameServerDaemon() {
	static std::mutex spawnMtx;
	static ULONGLONG lastSpawnAttemptMs = 0;
	static bool lastSpawnSucceeded = false;
	std::lock_guard<std::mutex> lock(spawnMtx);

	ULONGLONG now = GetTickCount64();
	if (lastSpawnAttemptMs != 0 && (now - lastSpawnAttemptMs) < 6000ULL) {
		return lastSpawnSucceeded;
	}
	lastSpawnAttemptMs = now;
	lastSpawnSucceeded = false;

	std::wstring installDir = ResolveInstallDirWithServer();
	if (installDir.empty()) {
		LogPrmFailure(L"Spawn failed: could not locate Karamax installDir containing nle_bridge\\frame_server\\server.mjs");
		return false;
	}

	// Prefer self-contained bundled node.exe shipped inside nle_bridge\frame_server
	// so .kmx works out of the box on clean Windows PCs without Node.js installed.
	std::wstring nodeExe = installDir + L"\\nle_bridge\\frame_server\\node.exe";
	if (!PathFileExistsW(nodeExe.c_str())) {
		nodeExe = ReadRegString(HKEY_CURRENT_USER, L"Software\\KaramaxStudio", L"NodeExe");
		if (nodeExe.empty() || !PathFileExistsW(nodeExe.c_str())) {
			nodeExe = L"C:\\Program Files\\nodejs\\node.exe";
			if (!PathFileExistsW(nodeExe.c_str())) {
				nodeExe = L"node.exe";
			}
		}
	}

	std::wstring serverScript = installDir + L"\\nle_bridge\\frame_server\\server.mjs";
	if (!PathFileExistsW(serverScript.c_str())) {
		LogPrmFailure(L"Spawn failed: missing server.mjs at " + serverScript);
		return false;
	}

	std::wstring cmdLine = L"\"" + nodeExe + L"\" \"" + serverScript + L"\"";
	std::vector<wchar_t> cmdBuf(cmdLine.begin(), cmdLine.end());
	cmdBuf.push_back(L'\0');

	STARTUPINFOW si{};
	si.cb = sizeof(si);
	si.dwFlags = STARTF_USESHOWWINDOW;
	si.wShowWindow = SW_HIDE;
	PROCESS_INFORMATION pi{};

	std::wstring workDir = installDir + L"\\nle_bridge\\frame_server";
	BOOL ok = CreateProcessW(
		nullptr,
		cmdBuf.data(),
		nullptr,
		nullptr,
		FALSE,
		CREATE_NO_WINDOW | DETACHED_PROCESS,
		nullptr,
		workDir.c_str(),
		&si,
		&pi
	);
	if (ok) {
		CloseHandle(pi.hThread);
		CloseHandle(pi.hProcess);
		lastSpawnSucceeded = true;
		return true;
	}
	DWORD errCode = GetLastError();
	LogPrmFailure(L"CreateProcessW failed (err=" + std::to_wstring(errCode) + L") nodeExe=" + nodeExe + L" script=" + serverScript);
	return false;
}

// ---------------------------------------------------------------------------
// Thread-Safe Persistent Named Pipe Client
// ---------------------------------------------------------------------------
class FramePipeClient {
public:
	~FramePipeClient() { Disconnect(); }

	void Disconnect() {
		if (pipe_ != INVALID_HANDLE_VALUE) {
			CloseHandle(pipe_);
			pipe_ = INVALID_HANDLE_VALUE;
		}
	}

	bool RequestFrame(
		const std::string& kmxPathUtf8,
		uint64_t mtimeMs,
		double timeSec,
		uint32_t reqW,
		uint32_t reqH,
		uint32_t& outStatus,
		uint32_t& outBandY,
		uint32_t& outBandH,
		std::vector<uint8_t>& outRgbaBand)
	{
		std::lock_guard<std::mutex> lock(mtx_);
		for (int attempt = 0; attempt < 2; ++attempt) {
			if (!EnsureConnected()) return false;
			if (DoExchange(kmxPathUtf8, mtimeMs, timeSec, reqW, reqH, outStatus, outBandY, outBandH, outRgbaBand)) {
				return true;
			}
			Disconnect();
		}
		return false;
	}

private:
	bool EnsureConnected() {
		if (pipe_ != INVALID_HANDLE_VALUE) return true;

		auto tryOpen = [&]() -> HANDLE {
			HANDLE h = CreateFileW(
				kPipeNameW,
				GENERIC_READ | GENERIC_WRITE,
				0,
				nullptr,
				OPEN_EXISTING,
				0,
				nullptr
			);
			if (h != INVALID_HANDLE_VALUE) return h;
			if (GetLastError() == ERROR_PIPE_BUSY) {
				if (WaitNamedPipeW(kPipeNameW, 2000)) {
					return CreateFileW(kPipeNameW, GENERIC_READ | GENERIC_WRITE, 0, nullptr, OPEN_EXISTING, 0, nullptr);
				}
			}
			return INVALID_HANDLE_VALUE;
		};

		pipe_ = tryOpen();
		if (pipe_ != INVALID_HANDLE_VALUE) {
			lastFailedConnectMs_ = 0;
			return true;
		}

		// Cooldown after a failed spawn so Premiere never stalls for seconds on every frame
		ULONGLONG now = GetTickCount64();
		if (lastFailedConnectMs_ != 0 && (now - lastFailedConnectMs_) < 8000ULL) {
			return false;
		}

		// Auto-spawn Frame Server if not running yet, polling briskly (25ms) up to 2.5s
		if (TryStartFrameServerDaemon()) {
			for (int i = 0; i < 100; ++i) {
				Sleep(25);
				pipe_ = tryOpen();
				if (pipe_ != INVALID_HANDLE_VALUE) {
					lastFailedConnectMs_ = 0;
					return true;
				}
			}
		}
		lastFailedConnectMs_ = GetTickCount64();
		return false;
	}

	bool WriteAll(const void* data, size_t len) {
		const uint8_t* p = static_cast<const uint8_t*>(data);
		size_t remain = len;
		while (remain > 0) {
			DWORD written = 0;
			DWORD chunk = static_cast<DWORD>(remain > 1048576 ? 1048576 : remain);
			if (!WriteFile(pipe_, p, chunk, &written, nullptr) || written == 0) return false;
			p += written;
			remain -= written;
		}
		return true;
	}

	bool ReadAll(void* data, size_t len) {
		uint8_t* p = static_cast<uint8_t*>(data);
		size_t remain = len;
		while (remain > 0) {
			DWORD got = 0;
			DWORD chunk = static_cast<DWORD>(remain > 1048576 ? 1048576 : remain);
			if (!ReadFile(pipe_, p, chunk, &got, nullptr) || got == 0) return false;
			p += got;
			remain -= got;
		}
		return true;
	}

	bool DoExchange(
		const std::string& kmxPathUtf8,
		uint64_t mtimeMs,
		double timeSec,
		uint32_t reqW,
		uint32_t reqH,
		uint32_t& outStatus,
		uint32_t& outBandY,
		uint32_t& outBandH,
		std::vector<uint8_t>& outRgbaBand)
	{
		uint32_t pathLen = static_cast<uint32_t>(kmxPathUtf8.size());
		std::vector<uint8_t> req(36 + pathLen);
		std::memcpy(req.data() + 0,  &kReqMagic, 4);
		std::memcpy(req.data() + 4,  &kCmdRender, 4);
		std::memcpy(req.data() + 8,  &reqW, 4);
		std::memcpy(req.data() + 12, &reqH, 4);
		std::memcpy(req.data() + 16, &timeSec, 8);
		std::memcpy(req.data() + 24, &mtimeMs, 8);
		std::memcpy(req.data() + 32, &pathLen, 4);
		if (pathLen > 0) {
			std::memcpy(req.data() + 36, kmxPathUtf8.data(), pathLen);
		}

		if (!WriteAll(req.data(), req.size())) return false;

		uint8_t hdr[32]{};
		if (!ReadAll(hdr, sizeof(hdr))) return false;

		uint32_t resMagic = 0, status = 0, resW = 0, resH = 0, bandY = 0, bandH = 0, payloadLen = 0;
		std::memcpy(&resMagic,   hdr + 0,  4);
		std::memcpy(&status,     hdr + 4,  4);
		std::memcpy(&resW,       hdr + 8,  4);
		std::memcpy(&resH,       hdr + 12, 4);
		std::memcpy(&bandY,      hdr + 16, 4);
		std::memcpy(&bandH,      hdr + 20, 4);
		std::memcpy(&payloadLen, hdr + 24, 4);

		if (resMagic != kResMagic) return false;
		if (payloadLen > 7680u * 4320u * 4u) return false;

		outStatus = status;
		outBandY = bandY;
		outBandH = bandH;
		outRgbaBand.resize(payloadLen);
		if (payloadLen > 0) {
			if (!ReadAll(outRgbaBand.data(), payloadLen)) return false;
		}
		return (status == kStatusOkBand || status == kStatusOkEmpty);
	}

	std::mutex mtx_;
	HANDLE pipe_ = INVALID_HANDLE_VALUE;
	ULONGLONG lastFailedConnectMs_ = 0;
};

// ---------------------------------------------------------------------------
// Per-Clip Importer Instance State
// ---------------------------------------------------------------------------
struct KmxClipInstance {
	HANDLE fileHandle = imInvalidHandleValue;
	std::wstring filePathW;
	std::string filePathUtf8;
	KmxHeaderMeta meta;
	csSDK_uint32 importerID = 0;
	PrTime ticksPerSecond = 254016000000LL;
	PrTime ticksPerFrame = 0;
	bool bgraIsTopLeft = false; // Premiere 4444 formats default to bottom-left origin

	SPBasicSuite* basicSuite = nullptr;
	PrSDKPPixCreatorSuite* ppixCreatorSuite = nullptr;
	PrSDKPPixSuite* ppixSuite = nullptr;
	PrSDKPPixCacheSuite* ppixCacheSuite = nullptr;
	PrSDKTimeSuite* timeSuite = nullptr;
	PrSDKImageProcessingSuite* imgProcSuite = nullptr;

	FramePipeClient pipeClient;
	std::vector<uint8_t> scratchRgba;
};

static void ReleaseSuites(KmxClipInstance* inst) {
	if (!inst || !inst->basicSuite) return;
	if (inst->ppixCreatorSuite) {
		inst->basicSuite->ReleaseSuite(kPrSDKPPixCreatorSuite, kPrSDKPPixCreatorSuiteVersion);
		inst->ppixCreatorSuite = nullptr;
	}
	if (inst->ppixSuite) {
		inst->basicSuite->ReleaseSuite(kPrSDKPPixSuite, kPrSDKPPixSuiteVersion);
		inst->ppixSuite = nullptr;
	}
	if (inst->ppixCacheSuite) {
		inst->basicSuite->ReleaseSuite(kPrSDKPPixCacheSuite, kPrSDKPPixCacheSuiteVersion);
		inst->ppixCacheSuite = nullptr;
	}
	if (inst->timeSuite) {
		inst->basicSuite->ReleaseSuite(kPrSDKTimeSuite, kPrSDKTimeSuiteVersion);
		inst->timeSuite = nullptr;
	}
	if (inst->imgProcSuite) {
		inst->basicSuite->ReleaseSuite(kPrSDKImageProcessingSuite, kPrSDKImageProcessingSuiteVersion);
		inst->imgProcSuite = nullptr;
	}
	inst->basicSuite = nullptr;
}

static void AcquireSuites(imStdParms* stdParms, KmxClipInstance* inst) {
	if (!inst || inst->basicSuite) return;
	if (!stdParms || !stdParms->piSuites || !stdParms->piSuites->utilFuncs) return;
	inst->basicSuite = stdParms->piSuites->utilFuncs->getSPBasicSuite();
	if (!inst->basicSuite) return;

	inst->basicSuite->AcquireSuite(kPrSDKPPixCreatorSuite, kPrSDKPPixCreatorSuiteVersion, (const void**)&inst->ppixCreatorSuite);
	inst->basicSuite->AcquireSuite(kPrSDKPPixSuite, kPrSDKPPixSuiteVersion, (const void**)&inst->ppixSuite);
	inst->basicSuite->AcquireSuite(kPrSDKPPixCacheSuite, kPrSDKPPixCacheSuiteVersion, (const void**)&inst->ppixCacheSuite);
	inst->basicSuite->AcquireSuite(kPrSDKTimeSuite, kPrSDKTimeSuiteVersion, (const void**)&inst->timeSuite);
	inst->basicSuite->AcquireSuite(kPrSDKImageProcessingSuite, kPrSDKImageProcessingSuiteVersion, (const void**)&inst->imgProcSuite);

	if (inst->timeSuite) {
		inst->timeSuite->GetTicksPerSecond(&inst->ticksPerSecond);
	}
	if (inst->imgProcSuite && inst->imgProcSuite->FormatIsOriginTopLeft) {
		prBool topLeft = kPrFalse;
		if (inst->imgProcSuite->FormatIsOriginTopLeft(PrPixelFormat_BGRA_4444_8u, &topLeft) == suiteError_NoError) {
			inst->bgraIsTopLeft = (topLeft != kPrFalse);
		}
	}
}

// ---------------------------------------------------------------------------
// Adobe MediaCore Importer Selectors
// ---------------------------------------------------------------------------
static prMALError KmxInit(imStdParms* stdParms, imImportInfoRec* importInfo) {
	importInfo->setupOnDblClk = kPrFalse;
	importInfo->canSave       = kPrFalse;
	importInfo->canDelete     = kPrFalse;
	importInfo->canResize     = kPrTrue; // Full-res on Export/Full monitor, fast 1/2 vector res for smooth 4K playback
	importInfo->canDoContinuousTime = kPrTrue;
	importInfo->noFile        = kPrFalse;
	importInfo->addToMenu     = imMenuNone;
	importInfo->hasSetup      = kPrFalse;
	importInfo->dontCache     = kPrFalse;
	importInfo->keepLoaded    = kPrFalse;
	importInfo->priority      = 10;
	if (stdParms->imInterfaceVer >= IMPORTMOD_VERSION_6) {
		importInfo->avoidAudioConform = kPrTrue;
	}
	return imIsCacheable;
}

static prMALError KmxGetIndFormat(imStdParms* /*stdParms*/, csSDK_size_t index, imIndFormatRec* fmtRec) {
	if (index != 0) return imBadFormatIndex;

	fmtRec->filetype         = kKmxFileType;
	fmtRec->canWriteTimecode = kPrFalse;
	fmtRec->flags            = xfCanOpen | xfCanImport | xfCanReplace | xfIsMovie;

	strcpy_s(fmtRec->FormatName, sizeof(fmtRec->FormatName), "Karamax Studio Karaoke (.kmx)");
	strcpy_s(fmtRec->FormatShortName, sizeof(fmtRec->FormatShortName), "Karamax (.kmx)");
	std::memset(fmtRec->PlatformExtension, 0, sizeof(fmtRec->PlatformExtension));
	strcpy_s(fmtRec->PlatformExtension, sizeof(fmtRec->PlatformExtension), "kmx");
	return malNoError;
}

static prMALError KmxGetIndPixelFormat(imStdParms* /*stdParms*/, csSDK_size_t index, imIndPixelFormatRec* pixRec) {
	if (index != 0) return imBadFormatIndex;
	pixRec->outPixelFormat = PrPixelFormat_BGRA_4444_8u;
	return malNoError;
}

static prMALError KmxOpenFile8(imStdParms* stdParms, imFileRef* fileRef, imFileOpenRec8* openRec) {
	if (!openRec || !openRec->fileinfo.filepath) return imBadFile;

	KmxHeaderMeta meta = ParseKmxHeaderFromPath(openRec->fileinfo.filepath);
	if (!meta.valid) return imBadFile;

	HANDLE h = CreateFileW(
		openRec->fileinfo.filepath,
		GENERIC_READ,
		FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
		nullptr,
		OPEN_EXISTING,
		FILE_ATTRIBUTE_NORMAL,
		nullptr
	);
	if (h == INVALID_HANDLE_VALUE) return imBadFile;

	KmxClipInstance* inst = reinterpret_cast<KmxClipInstance*>(openRec->privatedata);
	if (!inst) {
		inst = new KmxClipInstance();
		openRec->privatedata = inst;
	}
	inst->fileHandle   = h;
	inst->filePathW    = openRec->fileinfo.filepath;
	inst->filePathUtf8 = WideToUtf8(openRec->fileinfo.filepath);
	inst->meta         = meta;

	*fileRef = h;
	openRec->fileinfo.fileref  = h;
	openRec->fileinfo.filetype = kKmxFileType;
	AcquireSuites(stdParms, inst);
	return malNoError;
}

static prMALError KmxQuietFile(imStdParms* /*stdParms*/, imFileRef* fileRef, void* privateData) {
	KmxClipInstance* inst = reinterpret_cast<KmxClipInstance*>(privateData);
	if (fileRef && *fileRef != imInvalidHandleValue) {
		CloseHandle(*fileRef);
		*fileRef = imInvalidHandleValue;
	}
	if (inst) {
		inst->fileHandle = imInvalidHandleValue;
	}
	return malNoError;
}

static prMALError KmxCloseFile(imStdParms* stdParms, imFileRef* fileRef, void* privateData) {
	KmxQuietFile(stdParms, fileRef, privateData);
	KmxClipInstance* inst = reinterpret_cast<KmxClipInstance*>(privateData);
	if (inst) {
		inst->pipeClient.Disconnect();
		ReleaseSuites(inst);
		delete inst;
	}
	return malNoError;
}

static prMALError KmxGetInfo8(imStdParms* stdParms, imFileAccessRec8* fileAccess, imFileInfoRec8* fileInfo) {
	if (!fileAccess || !fileInfo || !fileAccess->filepath) return imBadFile;

	KmxClipInstance* inst = reinterpret_cast<KmxClipInstance*>(fileInfo->privatedata);
	if (!inst) {
		inst = new KmxClipInstance();
		fileInfo->privatedata = inst;
	}
	inst->filePathW    = fileAccess->filepath;
	inst->filePathUtf8 = WideToUtf8(fileAccess->filepath);
	inst->meta         = ParseKmxHeaderFromPath(fileAccess->filepath);
	if (!inst->meta.valid) return imBadFile;

	AcquireSuites(stdParms, inst);

	fileInfo->accessModes = kRandomAccessImport;
	fileInfo->hasVideo    = kPrTrue;
	fileInfo->hasAudio    = kPrFalse;
	fileInfo->hasDataRate = kPrFalse;

	fileInfo->vidInfo.subType                = kKmxFileType;
	fileInfo->vidInfo.imageWidth             = inst->meta.width;
	fileInfo->vidInfo.imageHeight            = inst->meta.height;
	fileInfo->vidInfo.depth                  = 32;
	fileInfo->vidInfo.fieldType              = prFieldsNone;
	fileInfo->vidInfo.alphaType              = alphaStraight;
	fileInfo->vidInfo.pixelAspectNum         = 1;
	fileInfo->vidInfo.pixelAspectDen         = 1;
	fileInfo->vidInfo.isStill                = kPrFalse;
	fileInfo->vidInfo.noDuration             = imNoDurationFalse;
	fileInfo->vidInfo.supportsAsyncIO        = kPrFalse;
	fileInfo->vidInfo.supportsGetSourceVideo = kPrTrue;
	fileInfo->vidInfo.hasPulldown            = kPrFalse;

	fileInfo->vidScale      = inst->meta.fps;
	fileInfo->vidSampleSize = 1;
	csSDK_int32 totalFrames = static_cast<csSDK_int32>(std::ceil(inst->meta.durationSec * inst->meta.fps));
	if (totalFrames < 1) totalFrames = 1;
	fileInfo->vidDuration = totalFrames;

	inst->ticksPerFrame = (inst->meta.fps > 0) ? (inst->ticksPerSecond / inst->meta.fps) : (inst->ticksPerSecond / 60);
	inst->importerID = fileInfo->vidInfo.importerID;

	return malNoError;
}

static prMALError KmxGetPreferredFrameSize(imStdParms* /*stdParms*/, imPreferredFrameSizeRec* prefRec) {
	KmxClipInstance* inst = reinterpret_cast<KmxClipInstance*>(prefRec->inPrivateData);
	int32_t baseW = inst ? inst->meta.width : 1920;
	int32_t baseH = inst ? inst->meta.height : 1080;

	// Index 0: Native full resolution (used for Full preview & Final Export)
	if (prefRec->inIndex == 0) {
		prefRec->outWidth  = baseW;
		prefRec->outHeight = baseH;
		return malNoError;
	}
	// Index 1: Crisp 1/2 vector resolution for 2K/4K timelines (e.g. 1920x1080 for 4K = 4x faster scrubbing!)
	if (prefRec->inIndex == 1 && baseW >= 2560) {
		prefRec->outWidth  = (baseW / 2) & ~1;
		prefRec->outHeight = (baseH / 2) & ~1;
		return malNoError;
	}
	// Index 2: Fast 1/4 vector resolution for 4K thumbnails / 1/4 playback
	if (prefRec->inIndex == 2 && baseW >= 3840) {
		prefRec->outWidth  = (baseW / 4) & ~1;
		prefRec->outHeight = (baseH / 4) & ~1;
		return malNoError;
	}
	return imOtherErr;
}

static void CopyRgbaBandToBgraPPix(
	char* ppixBase,
	csSDK_int32 rowBytes,
	int32_t width,
	int32_t height,
	bool isTopLeft,
	uint32_t status,
	uint32_t bandY,
	uint32_t bandH,
	const std::vector<uint8_t>& rgbaBand)
{
	const size_t lineBytes = static_cast<size_t>(width) * 4u;
	auto rowPtrAtTopDownY = [&](int32_t topDownY) -> uint8_t* {
		int32_t targetRow = isTopLeft ? topDownY : (height - 1 - topDownY);
		return reinterpret_cast<uint8_t*>(ppixBase + static_cast<ptrdiff_t>(targetRow) * static_cast<ptrdiff_t>(rowBytes));
	};

	if (status == kStatusOkEmpty || bandH == 0 || rgbaBand.empty()) {
		for (int32_t y = 0; y < height; ++y) {
			std::memset(rowPtrAtTopDownY(y), 0, lineBytes);
		}
		return;
	}

	const int32_t y0 = static_cast<int32_t>(bandY);
	const int32_t y1 = std::min<int32_t>(height, static_cast<int32_t>(bandY + bandH));

	// Zero rows above band
	for (int32_t y = 0; y < y0; ++y) {
		std::memset(rowPtrAtTopDownY(y), 0, lineBytes);
	}
	// Convert RGBA straight -> BGRA straight inside active band (fast 32-bit word swizzle)
	for (int32_t y = y0; y < y1; ++y) {
		const uint32_t* src = reinterpret_cast<const uint32_t*>(rgbaBand.data() + static_cast<size_t>(y - y0) * lineBytes);
		uint32_t* dst = reinterpret_cast<uint32_t*>(rowPtrAtTopDownY(y));
		for (int32_t x = 0; x < width; ++x) {
			const uint32_t px = src[x];
			dst[x] = (px & 0xFF00FF00u) | ((px & 0x00FF0000u) >> 16) | ((px & 0x000000FFu) << 16);
		}
	}
	// Zero rows below band
	for (int32_t y = y1; y < height; ++y) {
		std::memset(rowPtrAtTopDownY(y), 0, lineBytes);
	}
}

static prMALError KmxGetSourceVideo(imStdParms* stdParms, imFileRef /*fileRef*/, imSourceVideoRec* srcRec) {
	if (!srcRec || !srcRec->inPrivateData || !srcRec->outFrame) return imOtherErr;
	KmxClipInstance* inst = reinterpret_cast<KmxClipInstance*>(srcRec->inPrivateData);
	AcquireSuites(stdParms, inst);
	if (!inst->ppixCreatorSuite || !inst->ppixSuite) return imOtherErr;

	const uint64_t liveMtimeMs = GetFileMtimeMsW(inst->filePathW.c_str());
	const PrTime tps = inst->ticksPerSecond > 0 ? inst->ticksPerSecond : 254016000000LL;
	const PrTime tpf = inst->ticksPerFrame > 0 ? inst->ticksPerFrame : (tps / 60);
	const csSDK_int32 frameIdx = static_cast<csSDK_int32>(srcRec->inFrameTime / tpf);
	const double timeSec = static_cast<double>(srcRec->inFrameTime) / static_cast<double>(tps);

	int32_t reqW = inst->meta.width;
	int32_t reqH = inst->meta.height;
	if (srcRec->inNumFrameFormats > 0 && srcRec->inFrameFormats) {
		if (srcRec->inFrameFormats[0].inFrameWidth > 0 && srcRec->inFrameFormats[0].inFrameHeight > 0) {
			reqW = srcRec->inFrameFormats[0].inFrameWidth;
			reqH = srcRec->inFrameFormats[0].inFrameHeight;
		}
	}

	struct KmxCachePrefKey {
		uint64_t mtimeMs;
		int32_t width;
		int32_t height;
	};
	KmxCachePrefKey prefKey{ liveMtimeMs, reqW, reqH };

	// Check Premiere's native PPixCache ONLY for top preferred format [0] keyed by (mtimeMs, reqW, reqH)
	// so thumbnail / low-res requests can NEVER poison full-resolution playback or export!
	if (inst->ppixCacheSuite && srcRec->inNumFrameFormats > 0 && srcRec->inFrameFormats) {
		prSuiteError cacheHit = inst->ppixCacheSuite->GetFrameFromCache(
			inst->importerID,
			0,
			frameIdx,
			1,
			srcRec->inFrameFormats,
			srcRec->outFrame,
			&prefKey,
			static_cast<csSDK_int32>(sizeof(prefKey))
		);
		if (cacheHit == suiteError_NoError && *srcRec->outFrame != nullptr) {
			return malNoError;
		}
	}

	prRect bounds{};
	prSetRect(&bounds, 0, 0, reqW, reqH);
	prSuiteError cErr = inst->ppixCreatorSuite->CreatePPix(
		srcRec->outFrame,
		PrPPixBufferAccess_ReadWrite,
		PrPixelFormat_BGRA_4444_8u,
		&bounds
	);
	if (cErr != suiteError_NoError || !(*srcRec->outFrame)) {
		return imMemErr;
	}

	char* pixelBase = nullptr;
	csSDK_int32 rowBytes = 0;
	inst->ppixSuite->GetPixels(*srcRec->outFrame, PrPPixBufferAccess_ReadWrite, &pixelBase);
	inst->ppixSuite->GetRowBytes(*srcRec->outFrame, &rowBytes);
	if (!pixelBase) return imMemErr;

	uint32_t status = kStatusOkEmpty;
	uint32_t bandY = 0, bandH = 0;
	bool gotFrame = inst->pipeClient.RequestFrame(
		inst->filePathUtf8,
		liveMtimeMs,
		timeSec,
		static_cast<uint32_t>(reqW),
		static_cast<uint32_t>(reqH),
		status,
		bandY,
		bandH,
		inst->scratchRgba
	);
	if (!gotFrame) {
		status = kStatusOkEmpty;
		bandY = 0;
		bandH = 0;
		inst->scratchRgba.clear();
	}

	CopyRgbaBandToBgraPPix(
		pixelBase,
		rowBytes,
		reqW,
		reqH,
		inst->bgraIsTopLeft,
		status,
		bandY,
		bandH,
		inst->scratchRgba
	);

	// Cache only valid rendered frames keyed by (mtimeMs, reqW, reqH)
	if (gotFrame && inst->ppixCacheSuite) {
		inst->ppixCacheSuite->AddFrameToCache(
			inst->importerID,
			0,
			*srcRec->outFrame,
			frameIdx,
			&prefKey,
			static_cast<csSDK_int32>(sizeof(prefKey))
		);
	}

	return malNoError;
}

static prMALError KmxAnalysis(imStdParms* /*stdParms*/, imFileRef /*fileRef*/, imAnalysisRec* analysisRec) {
	if (analysisRec && analysisRec->buffer && analysisRec->buffersize > 0) {
		strcpy_s(analysisRec->buffer, analysisRec->buffersize, "Karamax Studio Live WYSIWYG Karaoke (BGRA 32-bit Straight Alpha)");
	}
	return malNoError;
}

// ---------------------------------------------------------------------------
// Exported MediaCore Entry Point
// ---------------------------------------------------------------------------
extern "C" {
PREMPLUGENTRY DllExport xImportEntry(
	csSDK_int32 selector,
	imStdParms* stdParms,
	void* param1,
	void* param2)
{
	switch (selector) {
		case imGetSupports8:
			return malSupports8;
		case imInit:
			return KmxInit(stdParms, reinterpret_cast<imImportInfoRec*>(param1));
		case imGetIndFormat:
			return KmxGetIndFormat(stdParms, reinterpret_cast<csSDK_size_t>(param1), reinterpret_cast<imIndFormatRec*>(param2));
		case imGetIndPixelFormat:
			return KmxGetIndPixelFormat(stdParms, reinterpret_cast<csSDK_size_t>(param1), reinterpret_cast<imIndPixelFormatRec*>(param2));
		case imOpenFile8:
			return KmxOpenFile8(stdParms, reinterpret_cast<imFileRef*>(param1), reinterpret_cast<imFileOpenRec8*>(param2));
		case imQuietFile:
			return KmxQuietFile(stdParms, reinterpret_cast<imFileRef*>(param1), param2);
		case imCloseFile:
			return KmxCloseFile(stdParms, reinterpret_cast<imFileRef*>(param1), param2);
		case imGetInfo8:
			return KmxGetInfo8(stdParms, reinterpret_cast<imFileAccessRec8*>(param1), reinterpret_cast<imFileInfoRec8*>(param2));
		case imGetPreferredFrameSize:
			return KmxGetPreferredFrameSize(stdParms, reinterpret_cast<imPreferredFrameSizeRec*>(param1));
		case imGetSourceVideo:
			return KmxGetSourceVideo(stdParms, reinterpret_cast<imFileRef>(param1), reinterpret_cast<imSourceVideoRec*>(param2));
		case imAnalysis:
			return KmxAnalysis(stdParms, reinterpret_cast<imFileRef>(param1), reinterpret_cast<imAnalysisRec*>(param2));
		case imShutdown:
			return malNoError;
		default:
			return imUnsupported;
	}
}
}
