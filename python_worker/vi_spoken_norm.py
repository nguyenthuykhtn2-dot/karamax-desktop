#!/usr/bin/env python3
"""
Vietnamese Written-to-Spoken Normalizer for nguyenvulebinh/lyric-alignment.
Converts numbers, times (0h, 13h30), percentages, fractions (24/7), and mixed
English/foreign loanwords into Vietnamese spoken syllables while preserving
native Vietnamese words with full diacritics untouched.
Zero external pip dependencies.
"""

import json
import re
import unicodedata
from pathlib import Path
from typing import Dict, List

_THIS_DIR = Path(__file__).resolve().parent
_READ_MAP_PATH = _THIS_DIR / "lyric_align_read_map.json"

_VI_DIACRITIC_RE = re.compile(
    r"[ăâđêôơưàáảãạằắẳẵặầấẩẫậèéẻẽẹềếểễệìíỉĩịòóỏõọồốổỗộờớởỡợùúủũụừứửữựỳýỷỹỵ]",
    re.IGNORECASE,
)

# Curated V-Pop / Rap / Karaoke English & foreign loanword pronunciations
_COMMON_EN_SPOKEN_MAP: Dict[str, str] = {
    "ok": "ô kê",
    "okay": "ô kê",
    "okey": "ô kê",
    "baby": "bây bi",
    "babe": "bây bi",
    "bae": "bây",
    "love": "lớp",
    "lover": "lớp vơ",
    "lovely": "lớp li",
    "you": "iu",
    "u": "iu",
    "your": "do",
    "me": "mi",
    "my": "mai",
    "mine": "mai",
    "we": "uy",
    "us": "ớt",
    "she": "si",
    "he": "hi",
    "they": "dây",
    "sorry": "xo ri",
    "lonely": "lôn li",
    "alone": "ơ lôn",
    "champagne": "sâm panh",
    "praha": "pờ ra ha",
    "karlovy": "ca lô vi",
    "lazne": "la nê",
    "lázně": "la nê",
    "endgame": "en gêm",
    "ironman": "ai ron men",
    "joker": "giốc cơ",
    "running": "răn ninh",
    "dream": "đờ rim",
    "dreams": "đờ rim",
    "party": "pác ti",
    "tonight": "tu nai",
    "night": "nai",
    "midnight": "mít nai",
    "forever": "pho e vơ",
    "never": "ne vơ",
    "ever": "e vơ",
    "goodbye": "gút bai",
    "bye": "bai",
    "hello": "hê lô",
    "hi": "hai",
    "hey": "hây",
    "yeah": "dê",
    "yea": "dê",
    "yes": "dét",
    "no": "nâu",
    "yuh": "dơ",
    "yah": "da",
    "oh": "ô",
    "ooh": "u",
    "wow": "oao",
    "crazy": "cờ rây di",
    "lady": "lây đi",
    "girl": "gơn",
    "girls": "gơn",
    "boy": "boi",
    "boys": "boi",
    "man": "men",
    "men": "men",
    "woman": "u mừn",
    "honey": "hăn ni",
    "darling": "đa linh",
    "sweet": "xờ uýt",
    "heart": "hát",
    "kiss": "kít",
    "miss": "mít",
    "stay": "xờ tây",
    "away": "ơ uây",
    "happy": "háp pi",
    "sad": "xát",
    "bad": "bát",
    "good": "gút",
    "cool": "cun",
    "hot": "hót",
    "top": "tóp",
    "remix": "ri mích",
    "rap": "ráp",
    "rapper": "ráp pơ",
    "chill": "chiu",
    "crush": "cờ rớt",
    "trap": "tráp",
    "swag": "xờ oác",
    "check": "chếch",
    "call": "côn",
    "phone": "phôn",
    "iphone": "ai phôn",
    "light": "lai",
    "lights": "lai",
    "time": "tham",
    "life": "lai",
    "fire": "phai ơ",
    "please": "pờ li",
    "thank": "thanh",
    "thanks": "thanh",
    "world": "uô",
    "star": "xờ ta",
    "stars": "xờ ta",
    "sky": "xờ cai",
    "fly": "phờ lai",
    "cry": "cờ rai",
    "smile": "xờ mai",
    "eyes": "ai",
    "eye": "ai",
    "mind": "mai",
    "soul": "xâu",
    "feel": "phiu",
    "feeling": "phiu linh",
    "real": "riu",
    "fake": "phếch",
    "game": "gêm",
    "play": "pờ lây",
    "player": "pờ lây ơ",
    "dance": "đan",
    "dancing": "đan xinh",
    "music": "miu dích",
    "song": "xong",
    "beat": "bít",
    "drop": "đờ róp",
    "show": "sâu",
    "club": "cờ lấp",
    "vip": "víp",
    "dj": "đi dây",
    "mc": "em xi",
    "mv": "em vi",
    "tiktok": "tích tóc",
    "youtube": "du túp",
    "facebook": "phây búc",
    "instagram": "in xờ ta gờ ram",
    "story": "xờ to ri",
    "wanna": "oa na",
    "gonna": "go na",
    "gotta": "gót ta",
    "just": "dớt",
    "with": "uýt",
    "without": "uýt ao",
    "about": "ơ bao",
    "bout": "bao",
    "don't": "đôn",
    "dont": "đôn",
    "can't": "can",
    "cant": "can",
    "won't": "uôn",
    "ain't": "ên",
    "i'm": "am",
    "im": "am",
    "it's": "ít",
    "its": "ít",
    "that's": "đát",
    "let's": "lét",
    "let": "lét",
    "go": "gâu",
    "come": "căm",
    "back": "bách",
    "down": "đao",
    "up": "ắp",
    "out": "ao",
    "over": "âu vơ",
    "again": "ơ gên",
    "more": "mo",
    "all": "ôn",
    "only": "ôn li",
    "one": "oăn",
    "two": "tu",
    "three": "thờ ri",
    "four": "pho",
    "five": "phai",
    "six": "xích",
    "seven": "xe vừn",
    "eight": "ết",
    "nine": "nai",
    "ten": "ten",
    "zero": "dê rô",
    "million": "mi li ừn",
    "billion": "bi li ừn",
    "money": "măn ni",
    "cash": "cát",
    "rich": "rích",
    "king": "kinh",
    "queen": "quyn",
    "angel": "en dồ",
    "devil": "đe vồ",
    "heaven": "he vừn",
    "hell": "heo",
    "summer": "xăm mơ",
    "winter": "uin tơ",
    "rain": "rên",
    "sun": "xăn",
    "moon": "mun",
    "shine": "sai",
    "shinee": "sai ni",
    "coffee": "cà phê",
    "cafe": "cà phê",
    "bar": "ba",
    "car": "ca",
    "super": "xúp pơ",
    "style": "xờ tai",
    "fashion": "phát sừn",
    "handsome": "hen xăm",
    "beautiful": "biu ti phun",
    "pretty": "pờ rít ti",
    "cute": "kiu",
    "sexy": "xếch xi",
    "free": "phờ ri",
    "freedom": "phờ ri đầm",
    "peace": "pít",
    "friend": "phờ ren",
    "friends": "phờ ren",
    "best": "bét",
    "first": "phớt",
    "last": "lát",
    "next": "nếch",
    "now": "nao",
    "here": "hia",
    "there": "đe",
    "where": "oe",
    "when": "oen",
    "why": "oai",
    "what": "oát",
    "who": "hu",
    "how": "hao",
    "know": "nâu",
    "think": "thinh",
    "want": "oan",
    "need": "nít",
    "like": "lai",
    "make": "mếch",
    "take": "tếch",
    "give": "gíp",
    "stop": "xờ tóp",
    "hold": "hâu",
    "touch": "tắt",
    "fall": "phôn",
    "falling": "phôn linh",
    "wait": "uết",
    "waiting": "uết tinh",
    "break": "bờ rếch",
    "broken": "bờ rốc cần",
    "pain": "pên",
    "tears": "tia",
    "memory": "me mô ri",
    "memories": "me mô ri",
    "goodbye": "gút bai",
    "amee": "ây mi",
    "karamax": "ca ra mắc",
}

_READ_MAP: Dict[str, str] = {}
if _READ_MAP_PATH.exists():
    try:
        raw_map = json.loads(_READ_MAP_PATH.read_text(encoding="utf-8-sig"))
        if isinstance(raw_map, dict):
            for k, v in raw_map.items():
                ks = str(k or "").strip().lower()
                vs = str(v or "").strip().lower()
                if ks and vs:
                    _READ_MAP[ks] = vs
    except Exception:
        pass
for _k, _v in _COMMON_EN_SPOKEN_MAP.items():
    _READ_MAP.setdefault(_k, _v)

_VI_DIGITS = ["không", "một", "hai", "ba", "bốn", "năm", "sáu", "bảy", "tám", "chín"]


def _read_two_digits(n: int, has_hundreds: bool = False) -> str:
    tens, ones = divmod(n, 10)
    if tens == 0:
        if ones == 0:
            return ""
        return (f"linh {_VI_DIGITS[ones]}" if has_hundreds else _VI_DIGITS[ones])
    if tens == 1:
        if ones == 0:
            return "mười"
        if ones == 5:
            return "mười lăm"
        return f"mười {_VI_DIGITS[ones]}"
    parts = [f"{_VI_DIGITS[tens]} mươi"]
    if ones == 1:
        parts.append("mốt")
    elif ones == 4:
        parts.append("tư")
    elif ones == 5:
        parts.append("lăm")
    elif ones > 0:
        parts.append(_VI_DIGITS[ones])
    return " ".join(parts)


def _read_three_digits(n: int, force_hundreds: bool = False) -> str:
    hundreds, rem = divmod(n, 100)
    parts: List[str] = []
    if hundreds > 0 or force_hundreds:
        parts.append(f"{_VI_DIGITS[hundreds]} trăm")
    if rem > 0:
        parts.append(_read_two_digits(rem, has_hundreds=(hundreds > 0 or force_hundreds)))
    return " ".join(parts).strip()


def int_to_vietnamese(n: int) -> str:
    if n < 0:
        return "âm " + int_to_vietnamese(-n)
    if n == 0:
        return "không"
    if n >= 1_000_000_000_000:
        return " ".join(_VI_DIGITS[int(ch)] for ch in str(n))
    units = ["", "nghìn", "triệu", "tỷ"]
    groups: List[int] = []
    tmp = n
    while tmp > 0:
        groups.append(tmp % 1000)
        tmp //= 1000
    parts: List[str] = []
    for idx in range(len(groups) - 1, -1, -1):
        val = groups[idx]
        if val == 0:
            continue
        is_highest = idx == len(groups) - 1
        chunk = _read_three_digits(val, force_hundreds=(not is_highest))
        if chunk:
            parts.append(f"{chunk} {units[idx]}".strip())
    return " ".join(parts).strip()


_EN_OOV_CLUSTERS_RE = re.compile(
    r"[fjzw]|(?:sh|ck|wh|ee|oo|ou|igh|tion|sion|ing$|er$|ed$|ly$)|[a-z][bdflrsvxz]$",
    re.IGNORECASE,
)


def _approx_en_to_vi(word: str) -> str:
    """Lightweight rule-based English->Vietnamese phonetic fallback for unmapped foreign words."""
    w = unicodedata.normalize("NFD", word.lower())
    w = "".join(ch for ch in w if unicodedata.category(ch) != "Mn")
    if not w or not w.isalpha():
        return word
    # Apply common English grapheme -> Vietnamese phoneme approximations
    rules = [
        (r"tion$", "sừn"),
        (r"sion$", "sừn"),
        (r"ight", "ai"),
        (r"ing$", "inh"),
        (r"ck", "c"),
        (r"ph", "ph"),
        (r"sh", "s"),
        (r"wh", "o"),
        (r"wr", "r"),
        (r"kn", "n"),
        (r"ee", "i"),
        (r"oo", "u"),
        (r"ou", "ao"),
        (r"ow$", "âu"),
        (r"ay$", "ây"),
        (r"ey$", "ây"),
        (r"ea", "i"),
        (r"f", "ph"),
        (r"w", "o"),
        (r"j", "d"),
        (r"z", "d"),
        (r"v$", "p"),
        (r"s$", ""),
        (r"e$", ""),
    ]
    out = w
    for pat, rep in rules:
        out = re.sub(pat, rep, out)
    out = re.sub(r"(.)\1+", r"\1", out)
    return out.strip() or w


def _normalize_single_atom(atom: str) -> str:
    clean = unicodedata.normalize("NFC", (atom or "").lower().strip(" -.?!,)(\"'…“”*_[]’`~"))
    if not clean:
        return ""

    # 1. Exact dictionary lookup (nguyenvulebinh read_map.json + V-Pop English dictionary)
    if clean in _READ_MAP:
        return _READ_MAP[clean]

    # 2. Time patterns: 0h, 13h, 13h30, 12:30
    m_time = re.fullmatch(r"(\d{1,2})\s*[h:]\s*(\d{1,2})?", clean)
    if m_time:
        hh = int(m_time.group(1))
        mm_s = m_time.group(2)
        if mm_s:
            return f"{int_to_vietnamese(hh)} giờ {int_to_vietnamese(int(mm_s))}"
        return f"{int_to_vietnamese(hh)} giờ"

    # 3. Percent pattern: 100%, 50%
    m_pct = re.fullmatch(r"(\d+)%", clean)
    if m_pct:
        return f"{int_to_vietnamese(int(m_pct.group(1)))} phần trăm"

    # 4. Fraction / ratio: 24/7, 1/2
    m_frac = re.fullmatch(r"(\d+)\s*/\s*(\d+)", clean)
    if m_frac:
        return f"{int_to_vietnamese(int(m_frac.group(1)))} trên {int_to_vietnamese(int(m_frac.group(2)))}"

    # 5. Pure integer (or thousand-separated 3.000 / 3,000)
    digits_clean = re.sub(r"[.,]", "", clean) if re.fullmatch(r"\d{1,3}(?:[.,]\d{3})+", clean) else clean
    if digits_clean.isdigit():
        if len(digits_clean) >= 2 and digits_clean.startswith("0"):
            return " ".join(_VI_DIGITS[int(c)] for c in digits_clean)
        return int_to_vietnamese(int(digits_clean))

    # 6. Mixed alphanumeric like "2in1", "18+", "3d", "mp3"
    if any(ch.isdigit() for ch in clean) and any(ch.isalpha() for ch in clean):
        parts = re.findall(r"\d+|[a-zA-ZÀ-ỹ]+", clean)
        out_parts = [_normalize_single_atom(p) for p in parts]
        return " ".join(p for p in out_parts if p)

    # 7. Native Vietnamese word (has diacritics or clean Vietnamese syllable) -> preserve untouched!
    if _VI_DIACRITIC_RE.search(clean):
        return clean

    # 8. Clearly non-Vietnamese English/foreign word -> approximate spoken form
    if len(clean) >= 3 and _EN_OOV_CLUSTERS_RE.search(clean):
        return _approx_en_to_vi(clean)

    return clean


def normalize_word_to_spoken_vi(token: str) -> str:
    """
    Convert a single written lyric token (which may contain punctuation, digits, or English)
    into space-separated Vietnamese spoken syllables ready for nguyenvulebinh/lyric-alignment CTC.
    """
    raw = unicodedata.normalize("NFC", (token or "").strip())
    if not raw:
        return ""
    # Fast path for exact match (keeps apostrophes like "don't", "i'm")
    low = raw.lower().strip(" -.?!,)(\"…“”*_[]`~")
    if low in _READ_MAP:
        return _READ_MAP[low]
    # Split on slashes/hyphens unless it's a numeric ratio like 24/7
    if re.fullmatch(r"\d+\s*/\s*\d+", low):
        return _normalize_single_atom(low)
    atoms = [a for a in re.split(r"[\s\-_/]+", low) if a]
    if not atoms:
        return ""
    out = [_normalize_single_atom(a) for a in atoms]
    return " ".join(p for p in out if p).strip()
