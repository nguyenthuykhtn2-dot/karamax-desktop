function exactVietnameseToken(word) {
  return (word || "").toLowerCase().normalize("NFC").replace(/[^\p{L}\p{N}]/gu, "");
}
function normalizeVietnameseToken(word) {
  return exactVietnameseToken(word).normalize("NFD").replace(/[\u0300-\u036f]/g, "").normalize("NFC").replace(/đ/g, "d");
}
var VI_STRONG_CLAUSE_STARTERS = /* @__PURE__ */ new Set([
  "nh\u01B0ng",
  "m\xE0",
  "n\xEAn",
  "v\xEC",
  "khi",
  "n\u1EBFu",
  "\u0111\u1EC3",
  "r\u1ED3i",
  "nay",
  "b\u1EDFi",
  "d\xF9",
  "tuy",
  "hay",
  "ho\u1EB7c",
  "c\xF9ng",
  "gi\u1ED1ng",
  "nh\u01B0",
  "v\u1EDBi",
  "t\u1EEB",
  "r\u1EB1ng",
  "t\u1EA1i",
  "ch\u1EC9",
  "v\u1EABn",
  "c\xF2n",
  "ch\u1EB3ng",
  "ch\u1EA3",
  "\u0111\u1EEBng",
  "h\xE3y",
  "ch\u1EAFc",
  "c\xF3",
  "\u0111\xE1nh",
  "b\u1EADn",
  "hy"
]);
var VI_SOFT_STARTERS = /* @__PURE__ */ new Set([
  "v\xE0",
  "l\xE0",
  "s\u1EBD",
  "\u0111\xE3",
  "\u0111ang",
  "tr\xEAn",
  "d\u01B0\u1EDBi",
  "trong",
  "ngo\xE0i",
  "gi\u1EEFa",
  "b\xEAn",
  "qua",
  "theo",
  "b\u1EB1ng",
  "th\u1EADt",
  "r\u1EA5t",
  "c\u1EE9",
  "m\u1EDBi",
  "v\u1EEBa",
  "kh\xF4ng",
  "ch\u01B0a",
  "c\u0169ng",
  "bao",
  "l\xE0m",
  "bi\u1EBFt",
  "bu\xF4ng",
  "quay",
  "b\u01B0\u1EDBc",
  "\xF4m",
  "gi\u1EEF",
  "x\xF3a",
  "qu\xEAn",
  "v\u1EBFt"
]);
var VI_HARD_NO_END = /* @__PURE__ */ new Set([
  // Conjunctions / subordinators
  "v\xE0",
  "nh\u01B0ng",
  "m\xE0",
  "n\xEAn",
  "v\xEC",
  "b\u1EDFi",
  "khi",
  "n\u1EBFu",
  "\u0111\u1EC3",
  "d\xF9",
  "tuy",
  "ho\u1EB7c",
  "r\u1EB1ng",
  "hay",
  "th\xEC",
  "d\xE0nh",
  "sao",
  // Prepositions / relational heads
  "c\u1EE7a",
  "cho",
  "v\u1EDBi",
  "c\xF9ng",
  "t\u1EEB",
  "trong",
  "tr\xEAn",
  "d\u01B0\u1EDBi",
  "ngo\xE0i",
  "gi\u1EEFa",
  "b\u1EB1ng",
  "nh\u01B0",
  "gi\u1ED1ng",
  "theo",
  "t\u1EA1i",
  "b\xEAn",
  "\u0111\u1EBFn",
  "t\u1EDBi",
  "b\u1EDFi",
  "qua",
  // Quantifiers / determiners / classifiers
  "m\u1ED9t",
  "hai",
  "ba",
  "b\u1ED1n",
  "v\xE0i",
  "m\u1EA5y",
  "nh\u1EEFng",
  "c\xE1c",
  "m\u1ECDi",
  "m\u1ED7i",
  "t\u1EEBng",
  "c\u1EA3",
  "chi\u1EBFc",
  "c\xE1i",
  "n\u1ED7i",
  "v\u1EBFt",
  "nh\xE0nh",
  "gi\u1ECDt",
  "c\u01A1n",
  "\xE1nh",
  "b\xF3ng",
  "ni\u1EC1m",
  "n\xE9t",
  "ch\xFAt",
  "k\u1EBB",
  "\u0111\xF3a",
  "c\xE1nh",
  "tia",
  "ng\u1ECDn",
  "m\u1EA3nh",
  "kh\xFAc",
  "b\u1EA3n",
  "chuy\u1EC7n",
  "l\u1EDDi",
  // Auxiliaries / adverbs / modals / copulas / verbs that require an immediate object
  "\u0111\xE3",
  "\u0111ang",
  "s\u1EBD",
  "v\u1EABn",
  "ch\u1EC9",
  "c\u0169ng",
  "\u0111\u1EC1u",
  "ch\u1EB3ng",
  "ch\u1EA3",
  "\u0111\u1EEBng",
  "h\xE3y",
  "ph\u1EA3i",
  "c\u1EA7n",
  "mu\u1ED1n",
  "\u0111\u1ECBnh",
  "b\u1ECB",
  "\u0111\u01B0\u1EE3c",
  "r\u1EA5t",
  "qu\xE1",
  "th\u1EADt",
  "c\u1EE9",
  "v\u1EEBa",
  "lu\xF4n",
  "c\xF3",
  "l\xE0",
  "\u0111\xE1nh",
  "b\u1ECF",
  "tr\u1EDF",
  "bu\xF4ng",
  "c\u01B0\u1EDBp",
  "thua",
  "h\u01A1n",
  "r\u1ED3i"
]);
var VI_SOFT_NO_END = /* @__PURE__ */ new Set(["kh\xF4ng", "ch\u01B0a", "c\xF2n", "m\u1EDBi", "l\u1EA1i"]);
var NAY_COMPOUND_PREVS = /* @__PURE__ */ new Set(["h\xF4m", "l\xE2u", "\u0111\u1EBFn", "t\u1EEB", "b\u1EA5y", "x\u01B0a", "tr\u01B0a", "chi\u1EC1u", "t\u1ED1i", "\u0111\xEAm", "s\xE1ng"]);
var VI_SENTENCE_FINALS = /* @__PURE__ */ new Set([
  "\xE0",
  "\u01A1i",
  "th\xF4i",
  "nh\xE9",
  "nh\u1EC9",
  "\u0111\xE2u",
  "\u0111\u1EA5y",
  "\u0111\xF3",
  "ch\u1EE9",
  "n\u1EEFa",
  "nha",
  "ha",
  "h\u1EA3",
  "v\u1EADy",
  "r\u1ED3i",
  "n\xE0o",
  "ch\u0103ng",
  "sao",
  "nh\u1EC9"
]);
var VI_SUBJECT_PRONOUNS = /* @__PURE__ */ new Set([
  "anh",
  "em",
  "t\xF4i",
  "ta",
  "m\xECnh",
  "ng\u01B0\u1EDDi",
  "c\xF4",
  "ch\xE0ng",
  "n\xE0ng",
  "h\u1ECD",
  "ch\xFAng"
]);
var VI_PREDICATE_AUX = /* @__PURE__ */ new Set([
  "c\xF2n",
  "v\u1EABn",
  "\u0111\xE3",
  "\u0111ang",
  "s\u1EBD",
  "c\u0169ng",
  "ch\u1EC9",
  "ph\u1EA3i",
  "mu\u1ED1n",
  "kh\xF4ng",
  "ch\u01B0a",
  "ch\u1EB3ng",
  "ch\u1EA3",
  "c\u1EE9",
  "\u0111\u1EC1u",
  "l\u1EA1i",
  "t\u1EEBng",
  "b\u1ECB",
  "\u0111\u01B0\u1EE3c",
  "n\u1EE1",
  "ch\u1EAFc",
  "n\xE0o"
]);
var VI_INSEPARABLE_BIGRAMS = /* @__PURE__ */ new Set([
  "co ay",
  "co ta",
  "anh ay",
  "em ay",
  "nguoi ta",
  "nguoi ay",
  "chung ta",
  "chung minh",
  "doi ta",
  "doi minh",
  "tat ca",
  "moi thu",
  "thu ba",
  "ke toi",
  "nguoi thu",
  "tinh yeu",
  "trai tim",
  "con tim",
  "vet son",
  "vanh moi",
  "doi moi",
  "bo moi",
  "khoe moi",
  "doi mat",
  "anh mat",
  "nuoc mat",
  "giot le",
  "le nhoa",
  "noi dau",
  "noi buon",
  "noi nho",
  "xot xa",
  "dau thuong",
  "thuong dau",
  "ton thuong",
  "vet thuong",
  "ky niem",
  "ky uc",
  "thanh xuan",
  "tuoi tre",
  "hanh phuc",
  "binh yen",
  "co don",
  "le loi",
  "lanh leo",
  "mong mo",
  "giac mo",
  "chiem bao",
  "the gian",
  "nhan gian",
  "cuoc doi",
  "doi nguoi",
  "thoi gian",
  "ngay thang",
  "nam thang",
  "thang nam",
  "hom qua",
  "hom nay",
  "ngay mai",
  "tuong lai",
  "qua khu",
  "bay gio",
  "luc nay",
  "gio day",
  "noi day",
  "noi nay",
  "noi dau",
  "phuong troi",
  "chan troi",
  "bau troi",
  "may troi",
  "anh trang",
  "anh sao",
  "mua roi",
  "gio bay",
  "nhanh hoa",
  "doa hoa",
  "canh hoa",
  "mua thu",
  "mua dong",
  "mua xuan",
  "mua ha",
  "con duong",
  "loi ve",
  "ngo vang",
  "pho cu",
  "ky vat",
  "thiep hong",
  "ao cuoi",
  "nhan cuoi",
  "le duong",
  "loi hua",
  "loi the",
  "loi noi",
  "noi doi",
  "co hoi",
  "ly do",
  "loi lam",
  "sai lam",
  "su that",
  "doi gian",
  "gian doi",
  "doi thay",
  "thay doi",
  "phan boi",
  "bac tinh",
  "vo tinh",
  "chung tinh",
  "si tinh",
  "tinh duyen",
  "duyen phan",
  "so phan",
  "dinh menh",
  "kiep nay",
  "kiep sau",
  "nghin trung",
  "ngan nam",
  "ngan lan",
  "van lan",
  "tram nam",
  "mot doi",
  "ca doi",
  "suot doi",
  "nhan duyen",
  "to duyen",
  "lan hon",
  "man nong",
  "nong nan",
  "diu dang",
  "ngot ngao",
  "dang cay",
  "cay dang",
  "nghen ngao",
  "rung rung",
  "long lanh",
  "lung linh",
  "menh mong",
  "menh mang",
  "mo nhat",
  "phai nhat",
  "nhat nhoa",
  "tan phai",
  "vo tan",
  "tan vo",
  "nat tan",
  "vo nat",
  "ran nut",
  "lac loi",
  "lac buoc",
  "bo vo",
  "choi voi",
  "chenh venh",
  "lenh denh",
  "boi roi",
  "thanh thoi",
  "voi vang",
  "voi va",
  "am tham",
  "lang tham",
  "lang le",
  "lang im",
  "im lang",
  "ngam ngui",
  "boi hoi",
  "xuyen xao",
  "xao xuyen",
  "van vuong",
  "luu luyen",
  "nho nhung",
  "mong nho",
  "nho thuong",
  "thuong nho",
  "yeu thuong",
  "thuong yeu",
  "nuong chieu",
  "chieu chuong",
  "hy sinh",
  "chan thanh",
  "ngay tho",
  "kho dai",
  "dai kho",
  "mu quang",
  "dau don",
  "don dau",
  "dau kho",
  "kho dau",
  "tuyet vong",
  "hy vong",
  "mong cho",
  "cho doi",
  "doi cho",
  "ngong trong",
  "trong ngong",
  "ban tam",
  "quan tam",
  "lo lang",
  "so hai",
  "bang hoang",
  "ngo ngang",
  "lanh lung",
  "hung ho",
  "tho o",
  "vo tam",
  "nhan tam",
  "tan nhan",
  "ngang trai",
  "tro treu",
  "e che",
  "phu phang",
  "be bang",
  "do dang",
  "muon mang",
  "voi the",
  "treu dua",
  "dua gion",
  "chon giau",
  "che giau",
  "bat khoc",
  "cuon trao",
  "tuon trao",
  "bua vay",
  "nhan chim",
  "nang ne",
  "giong bao",
  "nhuong nao",
  "sau cung",
  "khong sao",
  "nhe bang",
  "huyen nao",
  "dien dao",
  "som toi",
  "trang loi",
  "chim dam",
  "dong thuyen",
  "tan the",
  "vet xuoc",
  "chap va",
  "than ngan",
  "tho dai",
  "duyen no",
  "bo lo",
  "cuoi cot",
  "say tinh",
  "nguoi dung",
  "dan vat",
  "ban than",
  "hao gay",
  "chia tay",
  "ky uc",
  "ua ve",
  "ngay do",
  "hon doi",
  "lam loi",
  "thoi gian",
  "han gan",
  "chua lanh",
  "trat nhip",
  "khu hoi",
  "nhoi long",
  "chu re",
  "nua voi",
  "lam dau",
  "be dau",
  "dam sau",
  "vung ve",
  "bao giong",
  "heo may",
  "vut qua",
  "man mua",
  "nu cuoi",
  "tiec nuoi",
  "an tinh",
  "so day",
  "vu quy",
  "sang giau",
  "ke toi",
  "co loi",
  "quay buoc",
  "nhe nhang",
  "con gio",
  "troi xa",
  "ngung nho",
  "phep mau",
  "yen binh",
  "nep minh",
  "sai ten",
  "to hong",
  "sai loi",
  "lech phim",
  "ngoi dan",
  "nguyen uoc",
  "khi xua",
  "ngay xua",
  "hoang phi",
  "viet nhac",
  "lam tho",
  "dung xay",
  "xay dung",
  "ket thuc",
  "bat dau",
  "co gang",
  "xung dang",
  "vo nghia",
  "quay ve",
  "tro ve",
  "quay lai",
  "tro lai",
  "buoc qua",
  "di qua",
  "vuot qua",
  "di mat",
  "danh mat",
  "danh roi",
  "bo roi",
  "bo mac",
  "bo di",
  "ra di",
  "roi di",
  "roi xa",
  "cach xa",
  "chia xa",
  "chia ly",
  "chia tay",
  "buong tay",
  "nam tay",
  "om lay",
  "giu lay",
  "de lai",
  "o lai",
  "dung lai",
  "nhin lai",
  "ngoanh lai",
  "lau di",
  "xoa di",
  "quen di",
  "tan di",
  "bay di",
  "troi di",
  "qua di",
  "cuop di",
  "mang di",
  "di roi",
  "mat roi",
  "ve dau",
  "den dau",
  "o dau",
  "ra sao",
  "the nao",
  "tai sao",
  "vi sao",
  "lam sao",
  "bao lau",
  "bao nhieu",
  "biet bao",
  "nhu vay",
  "nhu the",
  "giong nhu",
  "duong nhu",
  "hinh nhu",
  "tua nhu",
  "khong the",
  "chang the",
  "khong con",
  "chang con",
  "chua tung",
  "chua bao",
  "khong bao",
  "khong nen",
  "nen loi",
  "qua doi",
  "mai mai",
  "mot minh",
  "rieng minh",
  "chinh minh",
  "ben nhau",
  "xa nhau",
  "mat nhau",
  "thuong nhau",
  "yeu nhau",
  "quen nhau",
  "gap nhau",
  "doi nhau",
  "tot hon",
  "nhieu hon",
  "dau hon",
  "buon hon",
  "khoc cuoi",
  "vay thoi",
  "the thoi",
  "the nay",
  "the kia",
  "luc nao",
  "khi nao",
  "noi nao",
  "cung thuong",
  "van thuong",
  "con thuong",
  "chua tin",
  "khong tin",
  "phai thua",
  "phai dau",
  "cuop anh",
  "thua mot",
  "mot nguoi",
  "mot tinh",
  "mot ke",
  "mot nhanh",
  "nhung loi",
  "nhung noi",
  "co hoa",
  "co qua",
  "hoa qua",
  "son tren",
  "loi em",
  "em ve",
  "hom nay",
  "dem nay",
  "toi nay",
  "chieu nay",
  "sang nay",
  "ngay nay",
  "lau nay",
  "den nay",
  "tu nay",
  "bay nay",
  "la ngoc",
  "canh vang",
  "co cay",
  "suy nghi",
  "nong can",
  "thieu nu",
  "luc binh",
  "an phan",
  "co chap",
  "mo loi",
  "ay nay",
  "hen the",
  "khe uoc",
  "hoang phi",
  "bi hai",
  "tha huong",
  "tay trang",
  "duyen kiep",
  "chuyen do",
  "trach than",
  "hong nhan",
  "phan bac",
  "bac nhu",
  "nhu voi",
  "ngan loi",
  "mo rong",
  "so phan",
  "kien chung",
  "cung chung",
  "chan tinh",
  "luyen luu",
  "nu cuoi",
  "nu hon",
  "long em",
  "long anh",
  "qua chung",
  "tam tri",
  "tung tung",
  "thoang say",
  "dua vui",
  "tu minh",
  "nguoi thuong",
  "ong troi",
  "sau nay",
  "nam ay",
  "may den",
  "hoa may",
  "mua giong",
  "uyen uong",
  "le bong",
  "that long",
  "thay long",
  "le rung",
  "hang le",
  "phuong nam",
  "phuong bac",
  "phuong dong",
  "phuong tay",
  "mien nam",
  "mien bac",
  "mien trung",
  "mien tay",
  "viet nam",
  "sai gon",
  "ha noi",
  "cuu long",
  "tay nguyen",
  "que huong",
  "dat nuoc",
  "dong song",
  "nuoc chay",
  "ben song",
  "vo ngua",
  "ngua o",
  "hong hoang",
  "bao giong",
  "ngo dong",
  "ca dao",
  "mai cheo",
  "kieu vang",
  "dong den",
  "day cuong",
  "ngan nam",
  "thuong nho",
  "vang mai",
  "nam nghe",
  "lang nghe"
]);
var VI_ONSETS = [
  "ngh",
  "ng",
  "nh",
  "ch",
  "tr",
  "th",
  "ph",
  "kh",
  "gh",
  "gi",
  "qu",
  "b",
  "c",
  "d",
  "g",
  "h",
  "k",
  "l",
  "m",
  "n",
  "p",
  "r",
  "s",
  "t",
  "v",
  "x"
];
function splitOnsetRhyme(norm) {
  for (const on of VI_ONSETS) {
    if (norm.startsWith(on) && norm.length > on.length) {
      return { onset: on, rhyme: norm.slice(on.length) };
    }
  }
  return { onset: "", rhyme: norm };
}
function looksLikeVietnameseReduplicative(aExact, bExact, aNorm, bNorm) {
  if (!aNorm || !bNorm || aNorm.length < 2 || bNorm.length < 2) return false;
  if (VI_SUBJECT_PRONOUNS.has(aExact) && aExact === bExact) return false;
  if (aExact === bExact) return true;
  const pa = splitOnsetRhyme(aNorm);
  const pb = splitOnsetRhyme(bNorm);
  if (pa.rhyme.length >= 2 && pa.rhyme === pb.rhyme) return true;
  if (pa.onset.length >= 2 && pa.onset === pb.onset) return true;
  return false;
}
function scoreVietnameseBreakBoundary(tokens, cut) {
  if (cut <= 0 || cut >= tokens.length) return -100;
  const prevRaw = tokens[cut - 1].text.trim();
  const nextRaw = tokens[cut].text.trim();
  const prevExact = exactVietnameseToken(prevRaw);
  const nextExact = exactVietnameseToken(nextRaw);
  const prev2Exact = cut >= 2 ? exactVietnameseToken(tokens[cut - 2].text) : "";
  const next2Exact = cut + 1 < tokens.length ? exactVietnameseToken(tokens[cut + 1].text) : "";
  const prevNorm = normalizeVietnameseToken(prevRaw);
  const nextNorm = normalizeVietnameseToken(nextRaw);
  const prev2Norm = cut >= 2 ? normalizeVietnameseToken(tokens[cut - 2].text) : "";
  const next2Norm = cut + 1 < tokens.length ? normalizeVietnameseToken(tokens[cut + 1].text) : "";
  let score = 0;
  const prevEnd = tokens[cut - 1].endTime;
  const nextStart = tokens[cut].startTime;
  if (typeof prevEnd === "number" && typeof nextStart === "number" && prevEnd > 0 && nextStart > prevEnd) {
    const gapSec = nextStart - prevEnd;
    if (gapSec >= 0.06) {
      score += Math.min(9.5, gapSec * 10);
    }
  }
  const isTrailingParentheticalAdlib = nextRaw.startsWith("(") && tokens.length - cut <= 3 && tokens[tokens.length - 1].text.endsWith(")");
  if (isTrailingParentheticalAdlib) {
    score -= 12;
  } else if (/[,;.?!…—–]$/.test(prevRaw)) {
    score += 7.5;
  }
  const nextFirstChar = nextRaw.replace(/^[^\p{L}]+/u, "").charAt(0);
  const nextIsTitleCase = Boolean(nextFirstChar) && nextFirstChar === nextFirstChar.toLocaleUpperCase("vi-VN") && nextFirstChar !== nextFirstChar.toLocaleLowerCase("vi-VN") && nextRaw !== nextRaw.toLocaleUpperCase("vi-VN");
  const prevFirstChar = prevRaw.replace(/^[^\p{L}]+/u, "").charAt(0);
  const prevIsLower = Boolean(prevFirstChar) && prevFirstChar === prevFirstChar.toLocaleLowerCase("vi-VN");
  const bigram = `${prevNorm} ${nextNorm}`;
  const isProperNounModifier = prevNorm === "phuong" || prevNorm === "mien" || prevNorm === "xu" || prevNorm === "dat" || prevNorm === "troi" || prevNorm === "song" || prevNorm === "bien" || prevNorm === "nui" || prevNorm === "pho" || prevNorm === "thanh" || prevNorm === "tinh" || prevNorm === "lang" || prevNorm === "ben" || prevNorm === "cau";
  if (nextIsTitleCase && prevIsLower && cut >= 3 && !VI_INSEPARABLE_BIGRAMS.has(bigram) && !isProperNounModifier) {
    score += 9;
  }
  if (prevExact === nextExact && VI_SUBJECT_PRONOUNS.has(prevExact)) {
    score += 6.5;
  }
  if (VI_SENTENCE_FINALS.has(prevExact)) {
    score += prevExact === "r\u1ED3i" && cut === 1 ? -4 : 5.5;
  }
  if (VI_SENTENCE_FINALS.has(nextExact) && nextExact !== "r\u1ED3i" && nextExact !== "sao") {
    score -= 6.5;
  }
  if (VI_INSEPARABLE_BIGRAMS.has(bigram)) {
    score -= 8;
  }
  if (prev2Norm === "nguoi" && prevNorm === "thu" && nextNorm === "ba" || prevNorm === "nguoi" && nextNorm === "thu" && next2Norm === "ba" || prev2Norm === "khong" && prevNorm === "nen" && nextNorm === "loi" || prevNorm === "khong" && nextNorm === "nen" && next2Norm === "loi" || prev2Norm === "khong" && prevNorm === "bao" && nextNorm === "gio" || prevNorm === "khong" && nextNorm === "bao" && next2Norm === "gio" || prev2Norm === "chua" && prevNorm === "bao" && nextNorm === "gio" || prevNorm === "chua" && nextNorm === "bao" && next2Norm === "gio" || prev2Norm === "la" && prevNorm === "ngoc" && nextNorm === "canh" || prevNorm === "ngoc" && nextNorm === "canh" && next2Norm === "vang" || prev2Norm === "phan" && prevNorm === "bac" && nextNorm === "nhu" || prevNorm === "bac" && nextNorm === "nhu" && next2Norm === "voi" || prev2Norm === "lo" && prevNorm === "mot" && nextNorm === "chuyen" || prevNorm === "mot" && nextNorm === "chuyen" && next2Norm === "do" || prev2Norm === "suy" && prevNorm === "nghi" && nextNorm === "nong" || prevNorm === "nghi" && nextNorm === "nong" && next2Norm === "can") {
    score -= 8.5;
  }
  if (looksLikeVietnameseReduplicative(prevExact, nextExact, prevNorm, nextNorm)) {
    score -= 4.5;
  }
  if (prev2Exact && prev2Exact === nextExact && (prev2Exact === "c\xF3" || prev2Exact === "\u0111\xE3" || prev2Exact === "ch\u1EEF" || prev2Exact === "kh\xF4ng" || prev2Exact === "t\u1EF1")) {
    score -= 8;
  }
  const isCompletedTung = prevExact === "t\u1EEBng" && (prev2Exact === "ch\u01B0a" || prev2Exact === "\u0111\xE3");
  if (prevExact === "nay" && !NAY_COMPOUND_PREVS.has(prev2Exact)) {
    score -= 6.5;
  } else if (isCompletedTung) {
    score += 2.5;
  } else if (VI_HARD_NO_END.has(prevExact) && !(prevExact === "r\u1ED3i" && cut >= 3)) {
    score -= 6.5;
  } else if (VI_SOFT_NO_END.has(prevExact)) {
    score -= 3;
  }
  if (VI_SUBJECT_PRONOUNS.has(prevExact) && VI_PREDICATE_AUX.has(nextExact)) {
    score -= 4;
  }
  if (nextExact === "nay" && !NAY_COMPOUND_PREVS.has(prevExact)) {
    score += 4.5;
  } else if (VI_STRONG_CLAUSE_STARTERS.has(nextExact)) {
    score += 3.8;
  } else if (VI_SOFT_STARTERS.has(nextExact)) {
    score += 1.6;
  }
  if (nextExact === "c\xF4" && (next2Exact === "\u1EA5y" || next2Exact === "ta") || nextExact === "anh" && next2Exact === "\u1EA5y" || nextExact === "ng\u01B0\u1EDDi" && (next2Exact === "\u1EA5y" || next2Exact === "ta") || nextExact === "ch\xFAng" && (next2Exact === "ta" || next2Exact === "m\xECnh")) {
    if (!VI_HARD_NO_END.has(prevExact)) {
      score += 4.2;
    }
  } else if (VI_SUBJECT_PRONOUNS.has(nextExact) && !VI_HARD_NO_END.has(prevExact)) {
    if (prevExact === "t\u1EEBng" || prevExact === "r\u1ED3i" || prevExact === "xong" || prevExact === "h\u1EBFt" || prevExact === "x\xE2y" || prevExact === "v\u1EC1" || prevExact === "\u0111i" || prevExact === "n\xF3i" || prevExact === "r\u01A1i") {
      score += 3.4;
    }
  }
  if ((prevExact === "\u0111i" || prevExact === "l\u1EA1i" || prevExact === "v\u1EC1") && !VI_INSEPARABLE_BIGRAMS.has(bigram)) {
    score += 2.2;
  }
  return score;
}
function computeSemanticSplitRanges(tokens, maxWords = 7) {
  const n = tokens.length;
  const limit = Math.max(3, Math.floor(maxWords));
  if (n === 0) return [];
  if (n <= limit) return [[0, n]];
  const minLines = Math.ceil(n / limit);
  const idealLen = n / minLines;
  const boundaryScore = new Array(n).fill(0);
  for (let cut = 1; cut < n; cut++) {
    boundaryScore[cut] = scoreVietnameseBreakBoundary(tokens, cut);
  }
  const solveForLineCount = (numLines) => {
    const NEG_INF = -1e9;
    const dp = Array.from(
      { length: numLines + 1 },
      () => new Array(n + 1).fill(NEG_INF)
    );
    const parent = Array.from(
      { length: numLines + 1 },
      () => new Array(n + 1).fill(-1)
    );
    dp[0][0] = 0;
    const targetLen = n / numLines;
    for (let k = 1; k <= numLines; k++) {
      const minPos = k;
      const maxPos = Math.min(n, k * limit);
      for (let end = minPos; end <= maxPos; end++) {
        const startMin = Math.max(k - 1, end - limit);
        const startMax = end - 1;
        for (let start = startMin; start <= startMax; start++) {
          if (dp[k - 1][start] <= NEG_INF / 2) continue;
          const chunkLen = end - start;
          let chunkScore = chunkLen === 1 ? -9 : chunkLen === 2 ? -1.4 : 0;
          chunkScore -= 0.35 * Math.abs(chunkLen - targetLen);
          const bScore = start > 0 ? boundaryScore[start] : 0;
          const cand = dp[k - 1][start] + chunkScore + bScore;
          if (cand > dp[k][end]) {
            dp[k][end] = cand;
            parent[k][end] = start;
          }
        }
      }
    }
    if (dp[numLines][n] <= NEG_INF / 2) return null;
    const ranges = [];
    let cur = n;
    let worstBoundary = Infinity;
    for (let k = numLines; k >= 1; k--) {
      const prev = parent[k][cur];
      ranges.push([prev, cur]);
      if (prev > 0) {
        worstBoundary = Math.min(worstBoundary, boundaryScore[prev]);
      }
      cur = prev;
    }
    ranges.reverse();
    return { ranges, totalScore: dp[numLines][n], worstBoundary };
  };
  const bestMin = solveForLineCount(minLines);
  if (!bestMin) {
    const fallback = [];
    for (let i = 0; i < n; i += limit) fallback.push([i, Math.min(n, i + limit)]);
    return fallback;
  }
  if (bestMin.worstBoundary <= -4.5 && n >= limit + 2) {
    const alt = solveForLineCount(minLines + 1);
    if (alt && alt.worstBoundary >= -1 && alt.ranges.every(([a, b]) => b - a >= 2)) {
      if (idealLen >= 4.5 || alt.totalScore > bestMin.totalScore + 3) {
        return alt.ranges;
      }
    }
  }
  return bestMin.ranges;
}

export {
  computeSemanticSplitRanges
};
