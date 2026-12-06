"""Lightweight output cleaning & repetition suppression utilities for Qwen3-ASR."""

from typing import Optional, Tuple

_ASR_TEXT_TAG = "<asr_text>"
_LANG_PREFIX = "language "


def detect_and_fix_repetitions(text: str, threshold: int = 12) -> str:
    """Collapse pathological character or short-pattern generation loops."""
    if not text:
        return ""

    res = []
    i = 0
    n = len(text)
    while i < n:
        count = 1
        while i + count < n and text[i + count] == text[i]:
            count += 1
        if count > threshold:
            res.append(text[i])
        else:
            res.append(text[i : i + count])
        i += count
    s = "".join(res)

    def _fix_patterns(val: str, thresh: int = 8, max_len: int = 24) -> str:
        ln = len(val)
        min_rep = thresh * 2
        if ln < min_rep:
            return val
        idx = 0
        out = []
        while idx <= ln - min_rep:
            matched = False
            for k in range(1, max_len + 1):
                if idx + k * thresh > ln:
                    break
                pat = val[idx : idx + k]
                if all(val[idx + r * k : idx + (r + 1) * k] == pat for r in range(1, thresh)):
                    end_idx = idx + thresh * k
                    while end_idx + k <= ln and val[end_idx : end_idx + k] == pat:
                        end_idx += k
                    out.append(pat)
                    out.append(_fix_patterns(val[end_idx:], thresh, max_len))
                    return "".join(out)
            out.append(val[idx])
            idx += 1
        out.append(val[idx:])
        return "".join(out)

    return _fix_patterns(s)


def parse_asr_output(raw: str, user_language: Optional[str] = None) -> Tuple[str, str]:
    """Parse raw Qwen3-ASR decoded string into (language, text)."""
    if raw is None:
        return "", ""
    s = detect_and_fix_repetitions(str(raw).strip())
    if not s:
        return "", ""

    if user_language:
        if _ASR_TEXT_TAG in s:
            _, s = s.split(_ASR_TEXT_TAG, 1)
        return user_language, s.strip()

    if _ASR_TEXT_TAG not in s:
        return "", s

    meta_part, text_part = s.split(_ASR_TEXT_TAG, 1)
    if "language none" in meta_part.lower():
        return "", text_part.strip()

    lang = ""
    for line in meta_part.splitlines():
        clean = line.strip()
        if clean.lower().startswith(_LANG_PREFIX):
            lang = clean[len(_LANG_PREFIX) :].strip()
            break
    return lang, text_part.strip()
