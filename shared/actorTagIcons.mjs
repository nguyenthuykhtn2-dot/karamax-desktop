var ACTOR_TAG_CLASSIC_BLUE = "#0E24DF";
var ACTOR_TAG_CLASSIC_RED = "#FF2B1E";
var ACTOR_TAG_PACKS = [
  {
    id: "pack-classic",
    label: "B\u1ED9 Ca s\u0129 Micro",
    subLabel: "T\u1EF1 \u0111\u1ED5i Nam / N\u1EEF / Song ca",
    maleIcon: "singer-classic-male",
    femaleIcon: "singer-classic-female",
    duetIcon: "singer-classic-duet"
  },
  {
    id: "pack-portrait",
    label: "B\u1ED9 Ch\xE2n dung MC",
    subLabel: "T\u1EF1 \u0111\u1ED5i Nam / N\u1EEF / Song ca",
    maleIcon: "singer-portrait-male",
    femaleIcon: "singer-portrait-female",
    duetIcon: "singer-portrait-duet"
  },
  {
    id: "pack-rapper",
    label: "B\u1ED9 Rapper Hip-Hop",
    subLabel: "T\u1EF1 \u0111\u1ED5i d\xE1ng Nam / N\u1EEF / Song ca",
    maleIcon: "singer-rapper-1",
    femaleIcon: "singer-rapper-3",
    duetIcon: "singer-rapper-2"
  },
  {
    id: "pack-folk",
    label: "B\u1ED9 Bolero / Tr\u1EEF t\xECnh",
    subLabel: "Nam c\u1ED5 \u0111i\u1EC3n \xB7 N\u1EEF m\u0169 \xB7 Song ca",
    maleIcon: "singer-folk-male",
    femaleIcon: "singer-folk-female",
    duetIcon: "singer-classic-duet"
  }
];
var ACTOR_TAG_SINGLE_ICONS = [
  {
    "id": "singer-classic-male",
    "label": "Ca s\u0129 Nam (Micro)",
    "shortLabel": "Nam Micro",
    "defaultRole": "Nam",
    "accentColor": "#0E24DF",
    "blueSvg": "M 32 7 L 40 7 L 41 9 L 41 12 L 43 16 L 45 17 L 46 20 L 50 24 L 49 26 L 50 29 L 53 37 L 50 40 L 45 40 L 45 45 L 50 48 L 56 47 L 61 48 L 69 54 L 74 60 L 77 60 L 78 59 L 75 42 L 71 38 L 64 36 L 61 32 L 58 32 L 56 31 L 56 28 L 59 25 L 64 27 L 67 25 L 75 27 L 77 29 L 84 29 L 86 31 L 86 32 L 81 32 L 80 35 L 82 37 L 82 41 L 84 44 L 87 55 L 88 58 L 90 65 L 90 73 L 87 77 L 76 75 L 69 71 L 68 71 L 67 74 L 62 73 L 61 74 L 60 78 L 61 93 L 8 92 L 7 88 L 9 82 L 9 79 L 6 77 L 7 67 L 12 55 L 14 51 L 20 46 L 20 44 L 25 38 L 20 31 L 19 27 L 19 23 L 20 18 L 24 13 L 30 10 Z M 89 35 L 90 37 L 90 40 L 88 37 Z M 91 40 L 92 43 L 92 46 L 90 43 Z M 93 48 L 94 48 L 93 50 L 92 50 Z",
    "blueAss": "m 32 7 l 40 7 41 9 41 12 43 16 45 17 46 20 50 24 49 26 50 29 53 37 50 40 45 40 45 45 50 48 56 47 61 48 69 54 74 60 77 60 78 59 75 42 71 38 64 36 61 32 58 32 56 31 56 28 59 25 64 27 67 25 75 27 77 29 84 29 86 31 86 32 81 32 80 35 82 37 82 41 84 44 87 55 88 58 90 65 90 73 87 77 76 75 69 71 68 71 67 74 62 73 61 74 60 78 61 93 8 92 7 88 9 82 9 79 6 77 7 67 12 55 14 51 20 46 20 44 25 38 20 31 19 27 19 23 20 18 24 13 30 10 m 89 35 l 90 37 90 40 88 37 m 91 40 l 92 43 92 46 90 43 m 93 48 l 94 48 93 50 92 50"
  },
  {
    "id": "singer-classic-female",
    "label": "Ca s\u0129 N\u1EEF (Micro)",
    "shortLabel": "N\u1EEF Micro",
    "defaultRole": "N\u1EEF",
    "accentColor": "#FF2B1E",
    "redSvg": "M 21 7 L 37 7 L 39 8 L 40 12 L 44 17 L 46 29 L 43 31 L 40 32 L 38 34 L 36 39 L 39 43 L 48 50 L 51 47 L 53 43 L 57 34 L 56 28 L 52 27 L 51 21 L 52 20 L 58 19 L 64 19 L 65 20 L 68 21 L 69 23 L 75 23 L 80 27 L 82 27 L 89 34 L 89 37 L 91 38 L 91 41 L 93 44 L 93 60 L 89 70 L 82 76 L 76 78 L 69 77 L 63 73 L 62 76 L 58 78 L 56 86 L 57 89 L 56 90 L 55 91 L 55 85 L 56 83 L 56 80 L 49 79 L 43 84 L 43 93 L 10 93 L 15 82 L 11 81 L 9 78 L 7 77 L 8 71 L 6 71 L 6 69 L 9 66 L 10 59 L 7 53 L 7 44 L 8 40 L 11 35 L 14 17 L 16 15 L 16 11 Z M 72 27 L 68 27 L 66 34 L 64 36 L 62 48 L 60 51 L 60 54 L 57 60 L 55 63 L 45 63 L 45 72 L 46 73 L 51 69 L 53 69 L 54 67 L 59 67 L 64 70 L 67 75 L 76 76 L 82 75 L 88 68 L 91 62 L 92 56 L 92 49 L 91 42 L 87 34 L 83 33 L 82 30 L 78 27 Z",
    "redAss": "m 21 7 l 37 7 39 8 40 12 44 17 46 29 43 31 40 32 38 34 36 39 39 43 48 50 51 47 53 43 57 34 56 28 52 27 51 21 52 20 58 19 64 19 65 20 68 21 69 23 75 23 80 27 82 27 89 34 89 37 91 38 91 41 93 44 93 60 89 70 82 76 76 78 69 77 63 73 62 76 58 78 56 86 57 89 56 90 55 91 55 85 56 83 56 80 49 79 43 84 43 93 10 93 15 82 11 81 9 78 7 77 8 71 6 71 6 69 9 66 10 59 7 53 7 44 8 40 11 35 14 17 16 15 16 11 m 72 27 l 68 27 66 34 64 36 62 48 60 51 60 54 57 60 55 63 45 63 45 72 46 73 51 69 53 69 54 67 59 67 64 70 67 75 76 76 82 75 88 68 91 62 92 56 92 49 91 42 87 34 83 33 82 30 78 27"
  },
  {
    "id": "singer-classic-duet",
    "label": "Song ca (Micro 2 m\xE0u)",
    "shortLabel": "Song ca",
    "defaultRole": "Song ca",
    "accentColor": "#0E24DF",
    "redSvg": "M 38 13 L 48 13 L 50 14 L 52 16 L 52 18 L 55 21 L 55 26 L 57 30 L 56 32 L 52 34 L 48 33 L 45 35 L 39 29 L 37 25 L 37 22 L 33 18 L 34 16 Z M 67 23 L 73 24 L 75 26 L 80 27 L 84 29 L 89 34 L 93 39 L 94 43 L 94 56 L 93 59 L 88 66 L 81 70 L 76 69 L 85 66 L 89 63 L 92 56 L 92 42 L 88 34 L 81 29 L 74 29 L 73 34 L 71 37 L 65 35 L 65 31 L 62 30 L 60 27 L 62 24 Z M 44 37 L 49 41 L 52 42 L 57 45 L 57 46 L 60 47 L 62 55 L 61 58 L 59 58 L 54 54 L 48 50 L 40 50 L 41 47 L 45 46 L 46 45 L 45 43 Z M 52 75 L 55 75 L 55 83 L 52 81 Z M 64 76 L 65 77 L 64 81 L 63 80 Z",
    "redAss": "m 38 13 l 48 13 50 14 52 16 52 18 55 21 55 26 57 30 56 32 52 34 48 33 45 35 39 29 37 25 37 22 33 18 34 16 m 67 23 l 73 24 75 26 80 27 84 29 89 34 93 39 94 43 94 56 93 59 88 66 81 70 76 69 85 66 89 63 92 56 92 42 88 34 81 29 74 29 73 34 71 37 65 35 65 31 62 30 60 27 62 24 m 44 37 l 49 41 52 42 57 45 57 46 60 47 62 55 61 58 59 58 54 54 48 50 40 50 41 47 45 46 46 45 45 43 m 52 75 l 55 75 55 83 52 81 m 64 76 l 65 77 64 81 63 80",
    "blueSvg": "M 32 19 L 34 20 L 36 26 L 42 32 L 42 37 L 44 42 L 41 45 L 38 46 L 37 48 L 42 51 L 50 52 L 55 55 L 60 61 L 62 61 L 63 61 L 62 49 L 61 46 L 59 44 L 53 41 L 51 39 L 47 39 L 47 35 L 49 33 L 51 35 L 53 35 L 55 34 L 64 37 L 69 37 L 71 39 L 71 40 L 68 39 L 66 40 L 73 64 L 73 73 L 70 75 L 63 73 L 57 70 L 55 72 L 51 72 L 50 87 L 8 87 L 9 77 L 6 74 L 7 68 L 12 55 L 17 51 L 19 47 L 22 44 L 21 42 L 17 36 L 17 28 L 19 25 L 25 22 L 27 19 Z M 73 44 L 74 45 L 76 53 L 75 52 Z",
    "blueAss": "m 32 19 l 34 20 36 26 42 32 42 37 44 42 41 45 38 46 37 48 42 51 50 52 55 55 60 61 62 61 63 61 62 49 61 46 59 44 53 41 51 39 47 39 47 35 49 33 51 35 53 35 55 34 64 37 69 37 71 39 71 40 68 39 66 40 73 64 73 73 70 75 63 73 57 70 55 72 51 72 50 87 8 87 9 77 6 74 7 68 12 55 17 51 19 47 22 44 21 42 17 36 17 28 19 25 25 22 27 19 m 73 44 l 74 45 76 53 75 52"
  },
  {
    "id": "singer-portrait-male",
    "label": "Ch\xE2n dung Nam (Vest)",
    "shortLabel": "Nam Vest",
    "defaultRole": "Nam",
    "accentColor": "#0E24DF",
    "blueSvg": "M 47 11 L 59 12 L 70 19 L 72 24 L 71 26 L 72 28 L 72 35 L 70 37 L 70 40 L 72 46 L 69 50 L 68 51 L 72 52 L 77 54 L 79 57 L 80 62 L 83 62 L 84 65 L 88 66 L 88 69 L 90 70 L 91 75 L 90 77 L 92 79 L 94 83 L 93 87 L 88 85 L 87 82 L 81 88 L 70 87 L 70 84 L 74 80 L 76 76 L 77 70 L 76 68 L 74 65 L 71 65 L 68 61 L 67 58 L 65 56 L 64 57 L 63 61 L 57 61 L 57 62 L 60 68 L 61 70 L 64 78 L 65 79 L 66 87 L 65 89 L 57 89 L 56 83 L 52 74 L 45 63 L 39 57 L 39 55 L 37 54 L 35 51 L 36 45 L 33 31 L 34 23 L 40 16 Z M 47 35 L 45 38 L 46 42 L 48 44 L 50 41 L 49 37 Z M 66 52 L 65 56 L 67 56 L 68 53 Z M 31 54 L 34 56 L 39 67 L 44 68 L 44 71 L 42 73 L 52 86 L 52 89 L 9 89 L 7 88 L 6 81 L 8 77 L 19 65 Z",
    "blueAss": "m 47 11 l 59 12 70 19 72 24 71 26 72 28 72 35 70 37 70 40 72 46 69 50 68 51 72 52 77 54 79 57 80 62 83 62 84 65 88 66 88 69 90 70 91 75 90 77 92 79 94 83 93 87 88 85 87 82 81 88 70 87 70 84 74 80 76 76 77 70 76 68 74 65 71 65 68 61 67 58 65 56 64 57 63 61 57 61 57 62 60 68 61 70 64 78 65 79 66 87 65 89 57 89 56 83 52 74 45 63 39 57 39 55 37 54 35 51 36 45 33 31 34 23 40 16 m 47 35 l 45 38 46 42 48 44 50 41 49 37 m 66 52 l 65 56 67 56 68 53 m 31 54 l 34 56 39 67 44 68 44 71 42 73 52 86 52 89 9 89 7 88 6 81 8 77 19 65"
  },
  {
    "id": "singer-portrait-female",
    "label": "Ch\xE2n dung N\u1EEF",
    "shortLabel": "N\u1EEF MC",
    "defaultRole": "N\u1EEF",
    "accentColor": "#FF2B1E",
    "redSvg": "M 57 11 L 69 11 L 71 12 L 76 12 L 83 17 L 88 22 L 88 29 L 85 32 L 82 33 L 79 35 L 80 47 L 78 49 L 75 49 L 74 53 L 73 54 L 72 56 L 74 56 L 75 54 L 81 54 L 83 55 L 84 58 L 86 60 L 86 65 L 90 68 L 94 75 L 94 78 L 93 80 L 94 82 L 93 88 L 90 87 L 89 85 L 88 85 L 87 82 L 83 86 L 78 89 L 70 88 L 70 84 L 72 83 L 75 75 L 76 74 L 77 71 L 78 69 L 78 68 L 72 63 L 72 59 L 70 61 L 67 61 L 63 59 L 58 58 L 51 59 L 46 61 L 45 65 L 50 78 L 52 83 L 51 86 L 52 87 L 45 89 L 42 89 L 9 89 L 7 88 L 6 39 L 8 37 L 11 36 L 16 39 L 28 47 L 36 47 L 41 45 L 42 42 L 41 37 L 34 30 L 32 30 L 32 28 L 29 28 L 26 26 L 26 22 L 29 21 L 33 23 L 38 23 L 44 17 L 47 16 L 48 14 Z M 56 35 L 55 40 L 58 44 L 58 39 L 57 36 Z M 56 46 L 53 49 L 55 50 L 57 48 Z",
    "redAss": "m 57 11 l 69 11 71 12 76 12 83 17 88 22 88 29 85 32 82 33 79 35 80 47 78 49 75 49 74 53 73 54 72 56 74 56 75 54 81 54 83 55 84 58 86 60 86 65 90 68 94 75 94 78 93 80 94 82 93 88 90 87 89 85 88 85 87 82 83 86 78 89 70 88 70 84 72 83 75 75 76 74 77 71 78 69 78 68 72 63 72 59 70 61 67 61 63 59 58 58 51 59 46 61 45 65 50 78 52 83 51 86 52 87 45 89 42 89 9 89 7 88 6 39 8 37 11 36 16 39 28 47 36 47 41 45 42 42 41 37 34 30 32 30 32 28 29 28 26 26 26 22 29 21 33 23 38 23 44 17 47 16 48 14 m 56 35 l 55 40 58 44 58 39 57 36 m 56 46 l 53 49 55 50 57 48"
  },
  {
    "id": "singer-portrait-duet",
    "label": "Ch\xE2n dung Song ca",
    "shortLabel": "Song ca MC",
    "defaultRole": "Song ca",
    "accentColor": "#FF2B1E",
    "redSvg": "M 57 11 L 70 11 L 76 12 L 83 17 L 88 22 L 88 29 L 85 32 L 82 33 L 79 36 L 80 47 L 78 49 L 75 50 L 74 53 L 72 55 L 71 57 L 72 57 L 74 56 L 75 54 L 80 54 L 85 59 L 86 65 L 90 68 L 94 75 L 94 78 L 93 80 L 94 82 L 93 88 L 91 88 L 88 85 L 87 82 L 85 85 L 82 86 L 78 89 L 70 89 L 70 86 L 74 78 L 77 70 L 79 68 L 78 66 L 75 66 L 72 63 L 71 59 L 70 61 L 67 61 L 63 59 L 55 58 L 46 61 L 44 64 L 48 71 L 51 82 L 51 87 L 49 89 L 33 89 L 32 86 L 26 81 L 25 79 L 21 79 L 21 77 L 19 77 L 19 75 L 17 74 L 17 71 L 15 70 L 14 66 L 12 66 L 11 64 L 8 63 L 6 61 L 7 37 L 12 37 L 21 41 L 24 45 L 28 47 L 36 47 L 38 46 L 40 45 L 41 42 L 41 37 L 34 30 L 26 25 L 26 22 L 28 21 L 31 23 L 36 23 L 40 21 L 48 14 Z M 56 35 L 55 40 L 58 44 L 58 39 L 57 35 Z M 57 45 L 55 46 L 53 49 L 56 50 Z",
    "redAss": "m 57 11 l 70 11 76 12 83 17 88 22 88 29 85 32 82 33 79 36 80 47 78 49 75 50 74 53 72 55 71 57 72 57 74 56 75 54 80 54 85 59 86 65 90 68 94 75 94 78 93 80 94 82 93 88 91 88 88 85 87 82 85 85 82 86 78 89 70 89 70 86 74 78 77 70 79 68 78 66 75 66 72 63 71 59 70 61 67 61 63 59 55 58 46 61 44 64 48 71 51 82 51 87 49 89 33 89 32 86 26 81 25 79 21 79 21 77 19 77 19 75 17 74 17 71 15 70 14 66 12 66 11 64 8 63 6 61 7 37 12 37 21 41 24 45 28 47 36 47 38 46 40 45 41 42 41 37 34 30 26 25 26 22 28 21 31 23 36 23 40 21 48 14 m 56 35 l 55 40 58 44 58 39 57 35 m 57 45 l 55 46 53 49 56 50",
    "blueSvg": "M 7 63 L 10 63 L 14 66 L 15 69 L 17 71 L 17 76 L 21 77 L 22 78 L 25 79 L 26 81 L 28 81 L 28 83 L 30 84 L 30 88 L 9 89 L 7 88 Z",
    "blueAss": "m 7 63 l 10 63 14 66 15 69 17 71 17 76 21 77 22 78 25 79 26 81 28 81 28 83 30 84 30 88 9 89 7 88"
  },
  {
    "id": "singer-rapper-1",
    "label": "Rapper 1 (Ch\u1EC9 tay)",
    "shortLabel": "Rapper 1",
    "defaultRole": "Nam",
    "accentColor": "#0E24DF",
    "blueSvg": "M 40 6 L 49 7 L 51 12 L 50 15 L 54 16 L 64 12 L 74 11 L 77 11 L 82 15 L 79 15 L 78 17 L 75 18 L 71 15 L 55 22 L 56 27 L 55 27 L 52 24 L 50 26 L 48 32 L 46 35 L 43 37 L 40 36 L 37 40 L 36 43 L 38 47 L 45 54 L 46 60 L 47 63 L 47 68 L 43 79 L 44 82 L 48 84 L 49 85 L 46 88 L 33 87 L 37 91 L 37 93 L 29 94 L 23 90 L 20 85 L 26 80 L 31 68 L 25 61 L 23 56 L 19 57 L 17 50 L 18 36 L 24 23 L 28 18 L 33 16 L 34 13 L 37 12 L 38 8 Z M 45 21 L 43 26 L 43 28 L 47 23 L 47 21 Z M 32 53 L 37 61 L 37 63 L 38 63 L 38 62 L 39 63 L 40 59 L 39 57 L 36 57 L 38 55 L 36 53 Z M 41 62 L 41 66 L 40 63 L 38 67 L 38 65 L 37 66 L 36 73 L 38 73 L 38 72 L 37 71 L 38 68 L 38 71 L 39 70 L 40 71 L 42 66 Z",
    "blueAss": "m 40 6 l 49 7 51 12 50 15 54 16 64 12 74 11 77 11 82 15 79 15 78 17 75 18 71 15 55 22 56 27 55 27 52 24 50 26 48 32 46 35 43 37 40 36 37 40 36 43 38 47 45 54 46 60 47 63 47 68 43 79 44 82 48 84 49 85 46 88 33 87 37 91 37 93 29 94 23 90 20 85 26 80 31 68 25 61 23 56 19 57 17 50 18 36 24 23 28 18 33 16 34 13 37 12 38 8 m 45 21 l 43 26 43 28 47 23 47 21 m 32 53 l 37 61 37 63 38 63 38 62 39 63 40 59 39 57 36 57 38 55 36 53 m 41 62 l 41 66 40 63 38 67 38 65 37 66 36 73 38 73 38 72 37 71 38 68 38 71 39 70 40 71 42 66"
  },
  {
    "id": "singer-rapper-2",
    "label": "Rapper 2 (Qu\u1EF3 h\xE1t)",
    "shortLabel": "Rapper 2",
    "defaultRole": "Song ca",
    "accentColor": "#0E24DF",
    "blueSvg": "M 7 6 L 10 7 L 15 10 L 17 6 L 18 6 L 19 8 L 19 13 L 23 17 L 25 18 L 35 24 L 41 24 L 43 23 L 54 22 L 55 15 L 52 14 L 51 11 L 54 11 L 57 12 L 61 9 L 68 9 L 70 11 L 72 14 L 72 21 L 74 19 L 78 19 L 85 24 L 86 26 L 82 27 L 89 42 L 89 47 L 87 48 L 83 49 L 72 47 L 71 47 L 70 51 L 73 53 L 83 57 L 86 60 L 90 62 L 93 65 L 93 75 L 87 83 L 92 90 L 92 92 L 91 94 L 85 94 L 82 92 L 81 90 L 77 87 L 75 84 L 77 82 L 77 75 L 65 69 L 60 69 L 60 72 L 63 76 L 63 81 L 59 83 L 58 86 L 53 91 L 48 92 L 45 91 L 42 83 L 41 80 L 41 71 L 43 68 L 43 58 L 44 51 L 42 34 L 29 31 L 25 28 L 21 23 L 20 21 L 11 16 L 7 12 Z M 70 24 L 69 26 L 76 31 L 77 31 L 76 29 L 72 26 Z",
    "blueAss": "m 7 6 l 10 7 15 10 17 6 18 6 19 8 19 13 23 17 25 18 35 24 41 24 43 23 54 22 55 15 52 14 51 11 54 11 57 12 61 9 68 9 70 11 72 14 72 21 74 19 78 19 85 24 86 26 82 27 89 42 89 47 87 48 83 49 72 47 71 47 70 51 73 53 83 57 86 60 90 62 93 65 93 75 87 83 92 90 92 92 91 94 85 94 82 92 81 90 77 87 75 84 77 82 77 75 65 69 60 69 60 72 63 76 63 81 59 83 58 86 53 91 48 92 45 91 42 83 41 80 41 71 43 68 43 58 44 51 42 34 29 31 25 28 21 23 20 21 11 16 7 12 m 70 24 l 69 26 76 31 77 31 76 29 72 26"
  },
  {
    "id": "singer-rapper-3",
    "label": "Rapper 3 (Nh\u1EA3y mic)",
    "shortLabel": "Rapper 3",
    "defaultRole": "Nam",
    "accentColor": "#0E24DF",
    "blueSvg": "M 37 6 L 44 6 L 46 8 L 46 12 L 44 19 L 54 22 L 70 36 L 77 46 L 80 48 L 84 49 L 83 51 L 84 52 L 84 53 L 82 53 L 80 55 L 77 53 L 75 54 L 73 49 L 66 41 L 64 37 L 58 34 L 58 38 L 60 44 L 61 54 L 58 62 L 58 71 L 73 81 L 75 83 L 77 86 L 77 92 L 75 94 L 69 94 L 69 89 L 67 87 L 61 83 L 54 81 L 48 76 L 43 63 L 39 64 L 34 67 L 38 84 L 30 87 L 23 87 L 23 84 L 27 82 L 28 79 L 26 78 L 26 74 L 23 65 L 23 60 L 30 54 L 36 50 L 39 50 L 42 47 L 40 45 L 38 35 L 35 30 L 32 31 L 30 29 L 18 30 L 16 28 L 16 26 L 19 21 L 24 17 L 27 14 L 24 9 L 26 9 L 28 11 L 30 11 L 33 12 L 34 10 Z M 33 18 L 31 19 L 28 19 L 25 22 L 25 24 L 34 22 Z",
    "blueAss": "m 37 6 l 44 6 46 8 46 12 44 19 54 22 70 36 77 46 80 48 84 49 83 51 84 52 84 53 82 53 80 55 77 53 75 54 73 49 66 41 64 37 58 34 58 38 60 44 61 54 58 62 58 71 73 81 75 83 77 86 77 92 75 94 69 94 69 89 67 87 61 83 54 81 48 76 43 63 39 64 34 67 38 84 30 87 23 87 23 84 27 82 28 79 26 78 26 74 23 65 23 60 30 54 36 50 39 50 42 47 40 45 38 35 35 30 32 31 30 29 18 30 16 28 16 26 19 21 24 17 27 14 24 9 26 9 28 11 30 11 33 12 34 10 m 33 18 l 31 19 28 19 25 22 25 24 34 22"
  },
  {
    "id": "singer-folk-male",
    "label": "Ca s\u0129 Nam (C\u1ED5 \u0111i\u1EC3n)",
    "shortLabel": "Nam C\u1ED5",
    "defaultRole": "Nam",
    "accentColor": "#0E24DF",
    "blueSvg": "M 40 11 L 45 11 L 50 13 L 55 18 L 57 22 L 56 24 L 57 26 L 60 24 L 62 22 L 66 24 L 69 23 L 69 21 L 71 20 L 72 19 L 75 18 L 76 19 L 76 22 L 70 28 L 74 31 L 74 34 L 86 44 L 91 51 L 93 53 L 94 57 L 90 61 L 85 63 L 73 63 L 66 61 L 63 61 L 59 64 L 55 62 L 53 63 L 47 74 L 42 89 L 7 89 L 6 52 L 13 46 L 17 44 L 33 39 L 34 36 L 29 26 L 32 17 L 35 14 L 36 13 Z M 58 36 L 57 43 L 55 44 L 53 44 L 53 45 L 59 46 L 72 51 L 75 51 L 75 49 L 73 45 L 71 44 L 69 40 L 62 40 L 60 38 L 59 37 Z",
    "blueAss": "m 40 11 l 45 11 50 13 55 18 57 22 56 24 57 26 60 24 62 22 66 24 69 23 69 21 71 20 72 19 75 18 76 19 76 22 70 28 74 31 74 34 86 44 91 51 93 53 94 57 90 61 85 63 73 63 66 61 63 61 59 64 55 62 53 63 47 74 42 89 7 89 6 52 13 46 17 44 33 39 34 36 29 26 32 17 35 14 36 13 m 58 36 l 57 43 55 44 53 44 53 45 59 46 72 51 75 51 75 49 73 45 71 44 69 40 62 40 60 38 59 37"
  },
  {
    "id": "singer-folk-female",
    "label": "Ca s\u0129 N\u1EEF (M\u0169 / Tr\u1EEF t\xECnh)",
    "shortLabel": "N\u1EEF Tr\u1EEF t\xECnh",
    "defaultRole": "N\u1EEF",
    "accentColor": "#FF2B1E",
    "whiteSvg": "M 41 17 L 51 17 L 54 19 L 57 31 L 55 41 L 59 46 L 68 52 L 73 60 L 77 63 L 85 73 L 88 74 L 93 83 L 51 83 L 50 79 L 46 73 L 41 81 L 46 83 L 7 83 L 9 80 L 15 74 L 12 69 L 12 59 L 15 48 L 20 37 L 29 25 L 35 19 Z",
    "whiteAss": "m 41 17 l 51 17 54 19 57 31 55 41 59 46 68 52 73 60 77 63 85 73 88 74 93 83 51 83 50 79 46 73 41 81 46 83 7 83 9 80 15 74 12 69 12 59 15 48 20 37 29 25 35 19",
    "redSvg": "M 41 16 L 51 16 L 54 19 L 56 24 L 57 31 L 55 41 L 59 46 L 65 50 L 68 52 L 73 60 L 77 63 L 81 69 L 85 73 L 88 74 L 94 83 L 94 84 L 51 84 L 49 77 L 45 73 L 41 81 L 46 84 L 6 84 L 9 80 L 15 74 L 13 70 L 12 59 L 15 48 L 20 37 L 29 25 L 35 19 Z M 46 30 L 41 36 L 33 41 L 32 47 L 30 46 L 29 44 L 28 44 L 26 45 L 28 49 L 31 50 L 33 54 L 37 57 L 39 57 L 41 53 L 42 52 L 43 53 L 45 51 L 46 51 L 48 53 L 48 58 L 50 57 L 52 46 L 50 40 L 49 35 Z M 53 37 L 51 38 L 52 42 L 53 39 Z M 54 43 L 58 48 L 58 49 L 63 52 L 63 54 L 55 49 L 53 46 L 52 47 L 57 53 L 56 53 L 52 49 L 52 50 L 54 52 L 53 52 L 52 51 L 52 53 L 57 57 L 61 58 L 68 64 L 73 62 L 73 61 L 70 58 L 67 53 L 63 49 L 58 47 Z M 17 52 L 15 60 L 16 62 L 17 60 L 17 54 Z M 45 52 L 43 55 L 38 65 L 38 64 L 43 55 L 42 54 L 41 54 L 41 56 L 38 59 L 35 67 L 33 67 L 31 63 L 30 63 L 33 73 L 34 73 L 34 77 L 34 79 L 38 82 L 39 82 L 42 78 L 44 72 L 46 61 L 44 65 L 44 63 L 47 54 L 41 65 L 41 64 L 45 54 Z M 31 53 L 29 60 L 34 65 L 38 58 L 33 56 Z M 52 54 L 50 59 L 48 60 L 46 68 L 46 72 L 47 73 L 54 73 L 59 76 L 62 76 L 64 77 L 70 79 L 73 81 L 79 82 L 77 81 L 77 80 L 76 78 L 74 76 L 74 74 L 68 74 L 66 72 L 65 69 L 67 65 L 63 61 L 61 59 L 55 57 Z M 29 64 L 28 67 L 25 70 L 30 73 L 33 76 L 33 73 L 31 71 Z",
    "redAss": "m 41 16 l 51 16 54 19 56 24 57 31 55 41 59 46 65 50 68 52 73 60 77 63 81 69 85 73 88 74 94 83 94 84 51 84 49 77 45 73 41 81 46 84 6 84 9 80 15 74 13 70 12 59 15 48 20 37 29 25 35 19 m 46 30 l 41 36 33 41 32 47 30 46 29 44 28 44 26 45 28 49 31 50 33 54 37 57 39 57 41 53 42 52 43 53 45 51 46 51 48 53 48 58 50 57 52 46 50 40 49 35 m 53 37 l 51 38 52 42 53 39 m 54 43 l 58 48 58 49 63 52 63 54 55 49 53 46 52 47 57 53 56 53 52 49 52 50 54 52 53 52 52 51 52 53 57 57 61 58 68 64 73 62 73 61 70 58 67 53 63 49 58 47 m 17 52 l 15 60 16 62 17 60 17 54 m 45 52 l 43 55 38 65 38 64 43 55 42 54 41 54 41 56 38 59 35 67 33 67 31 63 30 63 33 73 34 73 34 77 34 79 38 82 39 82 42 78 44 72 46 61 44 65 44 63 47 54 41 65 41 64 45 54 m 31 53 l 29 60 34 65 38 58 33 56 m 52 54 l 50 59 48 60 46 68 46 72 47 73 54 73 59 76 62 76 64 77 70 79 73 81 79 82 77 81 77 80 76 78 74 76 74 74 68 74 66 72 65 69 67 65 63 61 61 59 55 57 m 29 64 l 28 67 25 70 30 73 33 76 33 73 31 71"
  }
];
var ACTOR_TAG_PACK_MAP = Object.fromEntries(
  ACTOR_TAG_PACKS.map((p) => [p.id, p])
);
var ACTOR_TAG_SINGLE_MAP = Object.fromEntries(
  ACTOR_TAG_SINGLE_ICONS.map((ic) => [ic.id, ic])
);
function classifyActorRole(roleOrActor) {
  const norm = (roleOrActor || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/g, "d").trim();
  if (!norm) return "male";
  if (norm.includes("song") || norm.includes("duet") || norm.includes("chung") || norm.includes("ca hai")) {
    return "duet";
  }
  if (norm.includes("nu") || norm.includes("female") || norm.includes("girl") || norm.includes("chi")) {
    return "female";
  }
  return "male";
}
function resolveActorTagIcon(iconId, roleOrActor) {
  const roleKind = classifyActorRole(roleOrActor);
  const pack = iconId ? ACTOR_TAG_PACK_MAP[iconId] : void 0;
  let singleDef;
  if (pack) {
    const pickedId = roleKind === "female" ? pack.femaleIcon : roleKind === "duet" ? pack.duetIcon : pack.maleIcon;
    singleDef = ACTOR_TAG_SINGLE_MAP[pickedId];
  } else if (iconId && ACTOR_TAG_SINGLE_MAP[iconId]) {
    singleDef = ACTOR_TAG_SINGLE_MAP[iconId];
  }
  if (!singleDef) {
    singleDef = ACTOR_TAG_SINGLE_MAP["singer-classic-male"];
  }
  let blueColor = ACTOR_TAG_CLASSIC_BLUE;
  const redColor = ACTOR_TAG_CLASSIC_RED;
  if (pack?.id === "pack-rapper") {
    if (roleKind === "female") blueColor = ACTOR_TAG_CLASSIC_RED;
    else if (roleKind === "duet") blueColor = "#9333EA";
  }
  return {
    id: singleDef.id,
    label: singleDef.label,
    whiteSvg: singleDef.whiteSvg,
    whiteAss: singleDef.whiteAss,
    redSvg: singleDef.redSvg,
    redAss: singleDef.redAss,
    blueSvg: singleDef.blueSvg,
    blueAss: singleDef.blueAss,
    blueColor,
    redColor
  };
}
function normalizeActorTagKey(line) {
  return String(line?.actorName || line?.role || "Nam").trim().toLowerCase();
}
function shouldShowActorTagAtIndex(lines, index, rule = "on-change", effectiveSignals) {
  if (index < 0 || index >= lines.length) return false;
  if (rule === "every-line") return true;
  if (index === 0) return true;
  const curKey = normalizeActorTagKey(lines[index]);
  const prevKey = normalizeActorTagKey(lines[index - 1]);
  if (curKey !== prevKey) return true;
  if (rule !== "on-change-only") {
    if (effectiveSignals && Boolean(effectiveSignals[index])) return true;
    if (lines[index]?.forceSignal === true) return true;
  }
  return false;
}

export {
  resolveActorTagIcon,
  shouldShowActorTagAtIndex
};
