// Character maps indexed by ANSI physical positions. Base/Shift characters were
// checked against the local Monkeytype layout reference; these never remap input.
export const KEYMAPS = {
    "qwerty": {
        "label": "QWERTY",
        "rows": [
            [
                "`1234567890-=",
                "~!@#$%^&*()_+"
            ],
            [
                "qwertyuiop[]\\",
                "QWERTYUIOP{}|"
            ],
            [
                "asdfghjkl;'",
                "ASDFGHJKL:\""
            ],
            [
                "zxcvbnm,./",
                "ZXCVBNM<>?"
            ]
        ]
    },
    "colemak_dh": {
        "label": "Colemak-DH",
        "rows": [
            [
                "`1234567890-=",
                "~!@#$%^&*()_+"
            ],
            [
                "qwfpbjluy;[]\\",
                "QWFPBJLUY:{}|"
            ],
            [
                "arstgmneio'",
                "ARSTGMNEIO\""
            ],
            [
                "xcdvzkh,./",
                "XCDVZKH<>?"
            ]
        ]
    },
    "colemak": {
        "label": "Colemak",
        "rows": [
            [
                "`1234567890-=",
                "~!@#$%^&*()_+"
            ],
            [
                "qwfpgjluy;[]\\",
                "QWFPGJLUY:{}|"
            ],
            [
                "arstdhneio'",
                "ARSTDHNEIO\""
            ],
            [
                "zxcvbkm,./",
                "ZXCVBKM<>?"
            ]
        ]
    },
    "dvorak": {
        "label": "Dvorak",
        "rows": [
            [
                "`1234567890[]",
                "~!@#$%^&*(){}"
            ],
            [
                "',.pyfgcrl/=\\",
                "\"<>PYFGCRL?+|"
            ],
            [
                "aoeuidhtns-",
                "AOEUIDHTNS_"
            ],
            [
                ";qjkxbmwvz",
                ":QJKXBMWVZ"
            ]
        ]
    },
    "graphite": {
        "label": "Graphite",
        "rows": [
            [
                "`1234567890[]",
                "~!@#$%^&*(){}"
            ],
            [
                "bldwz'fouj;=\\",
                "BLDWZ_FOUJ:+|"
            ],
            [
                "nrtsgyhaei,",
                "NRTSGYHAEI?"
            ],
            [
                "qxmcvkp.-/",
                "QXMCVKP>\"<"
            ]
        ]
    },
    "canary": {
        "label": "Canary",
        "rows": [
            [
                "`1234567890-=",
                "~!@#$%^&*()_+"
            ],
            [
                "wlypkzxou;[]\\",
                "WLYPKZXOU:{}|"
            ],
            [
                "crstbfneia'",
                "CRSTBFNEIA\""
            ],
            [
                "jvdgqmh/,.",
                "JVDGQMH?<>"
            ]
        ]
    },
    "workman": {
        "label": "Workman",
        "rows": [
            [
                "`1234567890-=",
                "~!@#$%^&*()_+"
            ],
            [
                "qdrwbjfup;[]\\",
                "QDRWBJFUP:{}|"
            ],
            [
                "ashtgyneoi'",
                "ASHTGYNEOI\""
            ],
            [
                "zxmcvkl,./",
                "ZXMCVKL<>?"
            ]
        ]
    }
};
for (const map of Object.values(KEYMAPS)) {
    map.rows.forEach(Object.freeze); Object.freeze(map.rows); Object.freeze(map);
}
Object.freeze(KEYMAPS);
