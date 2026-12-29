// Generated from app/logic/settings_schema.py. Do not edit: the server and
// test/settings/test_settings_store.py rewrite it when the models change.
export const SETTINGS = {
  "app.startup": {
    "defaults": {
      "mode": "practice",
      "activity": "drill",
      "learning": false
    },
    "limits": {
      "mode": {
        "choices": [
          "practice",
          "book"
        ]
      },
      "activity": {
        "choices": [
          "drill",
          "english"
        ]
      }
    }
  },
  "app.steno_input": {
    "defaults": {
      "input_mode": "plover",
      "plover_plugin": true,
      "serial_port": "",
      "baud_rate": 9600,
      "hid_devices": [],
      "plover_life_port": 8765
    },
    "limits": {
      "input_mode": {
        "choices": [
          "plover",
          "gemini_pr",
          "plover_hid",
          "plover_life",
          "keyboard"
        ]
      },
      "baud_rate": {
        "min": 1200,
        "max": 1000000
      },
      "plover_life_port": {
        "min": 1024,
        "max": 65535
      }
    }
  },
  "app.steno_theory": {
    "defaults": {
      "theory": "lapwing",
      "dictionary": "standard",
      "dictionary_order": {},
      "dictionary_disabled": {}
    },
    "limits": {
      "theory": {
        "choices": [
          "lapwing",
          "plover"
        ]
      },
      "dictionary": {
        "choices": [
          "standard",
          "modify"
        ]
      }
    }
  },
  "app.steno_layout": {
    "defaults": {
      "view_mode": "steno",
      "outline_preference": "short"
    },
    "limits": {
      "view_mode": {
        "choices": [
          "steno",
          "qwerty",
          "both"
        ]
      },
      "outline_preference": {
        "choices": [
          "short",
          "long"
        ]
      }
    }
  },
  "app.keys_lapwing": {
    "defaults": {
      "number_bar": false,
      "hide_left_star": true,
      "hide_right_star": false,
      "idle_labels": "dim",
      "keymap": {
        "leftSUpper": "#"
      }
    },
    "limits": {
      "idle_labels": {
        "choices": [
          "show",
          "dim",
          "hide",
          "hide-all"
        ]
      }
    }
  },
  "app.keys_plover": {
    "defaults": {
      "number_bar": true,
      "hide_left_star": true,
      "hide_right_star": false,
      "idle_labels": "dim",
      "keymap": {}
    },
    "limits": {
      "idle_labels": {
        "choices": [
          "show",
          "dim",
          "hide",
          "hide-all"
        ]
      }
    }
  },
  "app.tape": {
    "defaults": {
      "show_word": true,
      "size_percent": 100,
      "visible_lines": 3
    },
    "limits": {
      "size_percent": {
        "min": 75,
        "max": 200,
        "step": 5
      },
      "visible_lines": {
        "min": 3,
        "max": 30
      }
    }
  },
  "app.history": {
    "defaults": {
      "save_recordings": false,
      "retention_days": 7,
      "min_wpm": 10,
      "min_accuracy": 75,
      "stop_save_minutes": 5,
      "show_drill": true
    },
    "limits": {
      "retention_days": {
        "choices": [
          7,
          30,
          90
        ]
      },
      "min_wpm": {
        "min": 0,
        "max": 150
      },
      "min_accuracy": {
        "min": 0,
        "max": 100
      },
      "stop_save_minutes": {
        "min": 2,
        "max": 20
      }
    }
  },
  "app.view": {
    "defaults": {
      "clock": true,
      "live_scores": true,
      "current_stroke": "top",
      "alternative_strokes": "compact"
    },
    "limits": {
      "current_stroke": {
        "choices": [
          "off",
          "top",
          "below"
        ]
      },
      "alternative_strokes": {
        "choices": [
          "off",
          "compact",
          "all"
        ]
      }
    }
  },
  "app.theme": {
    "defaults": {
      "theme": "dark"
    },
    "limits": {}
  },
  "app.voice": {
    "defaults": {
      "voice": "af_heart",
      "speed": 1.0,
      "engine": "gpu",
      "model": "kokoro-v1.0",
      "pause_comma": 0,
      "pause_period": 0,
      "pause_spam": 0,
      "pause_question": 600,
      "pause_exclamation": 600,
      "pause_colon": 400,
      "pause_semicolon": 400,
      "behavior_n": 0
    },
    "limits": {
      "speed": {
        "min": 0.5,
        "max": 3.0
      },
      "engine": {
        "choices": [
          "gpu",
          "cpu"
        ]
      },
      "pause_comma": {
        "min": 0,
        "max": 2000
      },
      "pause_period": {
        "min": 0,
        "max": 2000
      },
      "pause_spam": {
        "min": 0,
        "max": 2000
      },
      "pause_question": {
        "min": 0,
        "max": 2000
      },
      "pause_exclamation": {
        "min": 0,
        "max": 2000
      },
      "pause_colon": {
        "min": 0,
        "max": 2000
      },
      "pause_semicolon": {
        "min": 0,
        "max": 2000
      },
      "behavior_n": {
        "min": 0,
        "max": 2000
      }
    }
  },
  "app.lapwing_book": {
    "defaults": {
      "pinned": true,
      "page": "",
      "label": "",
      "percent": 0.0,
      "theme": "auto",
      "zoom": 100,
      "width": 750,
      "chapters_pinned": false,
      "toc_pinned": false,
      "return_group": "",
      "return_lesson": "",
      "return_page": "",
      "return_section": "",
      "return_label": ""
    },
    "limits": {
      "percent": {
        "min": 0.0,
        "max": 100.0
      },
      "theme": {
        "choices": [
          "auto",
          "light",
          "rust",
          "coal",
          "navy",
          "ayu"
        ]
      },
      "zoom": {
        "min": 50,
        "max": 200,
        "step": 10
      },
      "width": {
        "choices": [
          560,
          650,
          750,
          850,
          960,
          1080,
          1200,
          1400,
          "full"
        ]
      }
    }
  },
  "activity.drill": {
    "defaults": {
      "group": "",
      "lesson": ""
    },
    "limits": {}
  },
  "activity.english": {
    "defaults": {
      "pool": "1k",
      "input": "steno"
    },
    "limits": {
      "pool": {
        "choices": [
          "500",
          "1k",
          "5k",
          "10k",
          "25k",
          "50k",
          "60k",
          "310k"
        ]
      },
      "input": {
        "choices": [
          "qwerty",
          "steno"
        ]
      }
    }
  },
  "practice.text": {
    "defaults": {
      "font_family": "Georgia",
      "font_size": 26,
      "font_thickness": 0,
      "line_height": 1.8,
      "hyphenation": false
    },
    "limits": {
      "font_size": {
        "min": 14,
        "max": 40
      },
      "font_thickness": {
        "min": 0,
        "max": 12
      },
      "line_height": {
        "min": 1,
        "max": 2
      }
    }
  },
  "practice.display": {
    "defaults": {
      "margin_left": 25,
      "margin_right": 25,
      "margins_linked": true,
      "margin_left_open": 20,
      "margin_right_open": 20,
      "margins_linked_open": true,
      "text_y": 0,
      "line_display": "three",
      "sidebar": "auto"
    },
    "limits": {
      "margin_left": {
        "min": 0,
        "max": 35
      },
      "margin_right": {
        "min": 0,
        "max": 35
      },
      "margin_left_open": {
        "min": 0,
        "max": 35
      },
      "margin_right_open": {
        "min": 0,
        "max": 35
      },
      "text_y": {
        "min": 0,
        "max": 50
      },
      "line_display": {
        "choices": [
          "single",
          "three",
          "hidden"
        ]
      },
      "sidebar": {
        "choices": [
          "auto",
          "show"
        ]
      }
    }
  },
  "practice.board": {
    "defaults": {
      "board_y": 50,
      "board_size": 100,
      "split": false,
      "split_distance": 30,
      "qwerty_mode": "mirror",
      "qwerty_style": "staggered",
      "qwerty_layout": "qwerty",
      "number_row": true,
      "qwerty_split_distance": 30,
      "caps_notice": true
    },
    "limits": {
      "board_y": {
        "min": 0,
        "max": 100
      },
      "board_size": {
        "min": 100,
        "max": 250
      },
      "split_distance": {
        "min": 0,
        "max": 100
      },
      "qwerty_mode": {
        "choices": [
          "mirror",
          "off"
        ]
      },
      "qwerty_style": {
        "choices": [
          "staggered",
          "split",
          "matrix",
          "split_matrix",
          "alice"
        ]
      },
      "qwerty_layout": {
        "choices": [
          "qwerty",
          "colemak_dh",
          "colemak",
          "dvorak",
          "graphite",
          "canary",
          "workman"
        ]
      },
      "qwerty_split_distance": {
        "min": 0,
        "max": 100
      }
    }
  },
  "practice.feedback": {
    "defaults": {
      "diagram": "diagram",
      "hints": "only-error",
      "hint_delay_ms": 5000,
      "input_ruby": true,
      "ruby_highlight": true,
      "ruby_gap": 0,
      "blur_words": false
    },
    "limits": {
      "diagram": {
        "choices": [
          "diagram",
          "text",
          "off"
        ]
      },
      "hints": {
        "choices": [
          "instant",
          "delay",
          "on-error",
          "only-error",
          "off"
        ]
      },
      "hint_delay_ms": {
        "min": 0,
        "max": 60000
      },
      "ruby_gap": {
        "min": -24,
        "max": 24
      }
    }
  },
  "practice.tape": {
    "defaults": {
      "shown": true,
      "x": null,
      "y": null
    },
    "limits": {
      "x": {
        "min": 0
      },
      "y": {
        "min": 0
      }
    }
  },
  "practice.run": {
    "defaults": {
      "target": "words",
      "words": 100,
      "time_seconds": 60,
      "order": "default",
      "repeat": 1
    },
    "limits": {
      "target": {
        "choices": [
          "words",
          "time"
        ]
      },
      "words": {
        "min": 1,
        "max": 10000
      },
      "time_seconds": {
        "min": 1,
        "max": 9999
      },
      "order": {
        "choices": [
          "default",
          "random",
          "az",
          "za",
          "shortest",
          "longest"
        ]
      },
      "repeat": {
        "min": 1,
        "max": 99
      }
    }
  },
  "practice.drawer": {
    "defaults": {
      "speak": true,
      "delete_correct_words": true,
      "skip_words": true,
      "cursor_style": "default",
      "cursor_smooth": "medium",
      "cursor_blink": "solid",
      "case_sensitive": true,
      "space_match": "exact"
    },
    "limits": {
      "cursor_style": {
        "choices": [
          "off",
          "default",
          "block",
          "outline",
          "underline"
        ]
      },
      "cursor_smooth": {
        "choices": [
          "off",
          "fast",
          "medium",
          "slow"
        ]
      },
      "cursor_blink": {
        "choices": [
          "solid",
          "blink",
          "smooth",
          "phase",
          "expand"
        ]
      },
      "space_match": {
        "choices": [
          "off",
          "before",
          "after",
          "exact"
        ]
      }
    }
  },
  "practice.learning": {
    "defaults": {
      "max_repeats": 3,
      "spacing": "range",
      "gap_min": 3,
      "gap_max": 7,
      "override": false,
      "override_gap_min": 3,
      "override_gap_max": 6,
      "runaway_limit": 5
    },
    "limits": {
      "max_repeats": {
        "min": 1,
        "max": 3
      },
      "spacing": {
        "choices": [
          "range",
          "auto"
        ]
      },
      "gap_min": {
        "min": 3,
        "max": 30
      },
      "gap_max": {
        "min": 3,
        "max": 30
      },
      "override_gap_min": {
        "min": 3,
        "max": 30
      },
      "override_gap_max": {
        "min": 3,
        "max": 30
      },
      "runaway_limit": {
        "min": 0,
        "max": 9999
      }
    }
  },
  "book.text": {
    "defaults": {
      "font_family": "Georgia",
      "font_size": 26,
      "font_thickness": 0,
      "line_height": 1.0,
      "hyphenation": false
    },
    "limits": {
      "font_size": {
        "min": 14,
        "max": 40
      },
      "font_thickness": {
        "min": 0,
        "max": 12
      },
      "line_height": {
        "min": 1,
        "max": 2
      }
    }
  },
  "book.display": {
    "defaults": {
      "margin_left": 30,
      "margin_right": 30,
      "margins_linked": true,
      "display_crop_top": 20.0,
      "display_crop_bottom": 50.0,
      "scroll_crop_top": 10.0,
      "scroll_crop_bottom": 10.0,
      "scroll_follow": "band",
      "scroll_line_percent": 50.0
    },
    "limits": {
      "margin_left": {
        "min": 0,
        "max": 35
      },
      "margin_right": {
        "min": 0,
        "max": 35
      },
      "display_crop_top": {
        "min": 0,
        "max": 100
      },
      "display_crop_bottom": {
        "min": 0,
        "max": 100
      },
      "scroll_crop_top": {
        "min": 0,
        "max": 100
      },
      "scroll_crop_bottom": {
        "min": 0,
        "max": 100
      },
      "scroll_follow": {
        "choices": [
          "band",
          "line"
        ]
      },
      "scroll_line_percent": {
        "min": 0,
        "max": 100
      }
    }
  },
  "book.board": {
    "defaults": {
      "board_y": 50,
      "board_size": 100,
      "split": false,
      "split_distance": 30,
      "qwerty_mode": "mirror",
      "qwerty_style": "staggered",
      "qwerty_layout": "qwerty",
      "number_row": true,
      "qwerty_split_distance": 30,
      "caps_notice": true,
      "keyboard": "steno"
    },
    "limits": {
      "board_y": {
        "min": 0,
        "max": 100
      },
      "board_size": {
        "min": 100,
        "max": 250
      },
      "split_distance": {
        "min": 0,
        "max": 100
      },
      "qwerty_mode": {
        "choices": [
          "mirror",
          "off"
        ]
      },
      "qwerty_style": {
        "choices": [
          "staggered",
          "split",
          "matrix",
          "split_matrix",
          "alice"
        ]
      },
      "qwerty_layout": {
        "choices": [
          "qwerty",
          "colemak_dh",
          "colemak",
          "dvorak",
          "graphite",
          "canary",
          "workman"
        ]
      },
      "qwerty_split_distance": {
        "min": 0,
        "max": 100
      },
      "keyboard": {
        "choices": [
          "steno",
          "qwerty"
        ]
      }
    }
  },
  "book.feedback": {
    "defaults": {
      "diagram": "diagram",
      "hints": "off",
      "hint_delay_ms": 5000,
      "input_ruby": true,
      "ruby_highlight": true,
      "ruby_gap": 0,
      "blur_words": false
    },
    "limits": {
      "diagram": {
        "choices": [
          "diagram",
          "text",
          "off"
        ]
      },
      "hints": {
        "choices": [
          "instant",
          "delay",
          "on-error",
          "only-error",
          "off"
        ]
      },
      "hint_delay_ms": {
        "min": 0,
        "max": 60000
      },
      "ruby_gap": {
        "min": -24,
        "max": 24
      }
    }
  },
  "book.tape": {
    "defaults": {
      "shown": false,
      "x": null,
      "y": null
    },
    "limits": {
      "x": {
        "min": 0
      },
      "y": {
        "min": 0
      }
    }
  },
  "book.run": {
    "defaults": {
      "target": "time",
      "time_seconds": 60,
      "chunk": "short"
    },
    "limits": {
      "target": {
        "choices": [
          "time",
          "chunk"
        ]
      },
      "time_seconds": {
        "min": 1,
        "max": 9999
      },
      "chunk": {
        "choices": [
          "short",
          "medium",
          "long",
          "thicc"
        ]
      }
    }
  },
  "book.drawer": {
    "defaults": {
      "speak": true,
      "delete_correct_words": true,
      "skip_words": true,
      "cursor_style": "default",
      "cursor_smooth": "medium",
      "cursor_blink": "solid",
      "launch_reader": true,
      "media": true,
      "auto_enter": false,
      "punctuation": "strict",
      "continue_from": "word",
      "esc_goes_to": "run_start",
      "phrase_briefs": "prefer"
    },
    "limits": {
      "cursor_style": {
        "choices": [
          "off",
          "default",
          "block",
          "outline",
          "underline"
        ]
      },
      "cursor_smooth": {
        "choices": [
          "off",
          "fast",
          "medium",
          "slow"
        ]
      },
      "cursor_blink": {
        "choices": [
          "solid",
          "blink",
          "smooth",
          "phase",
          "expand"
        ]
      },
      "punctuation": {
        "choices": [
          "strict",
          "auto"
        ]
      },
      "continue_from": {
        "choices": [
          "word",
          "loop",
          "skip"
        ]
      },
      "esc_goes_to": {
        "choices": [
          "run_start",
          "next_chunk"
        ]
      },
      "phrase_briefs": {
        "choices": [
          "auto",
          "prefer"
        ]
      }
    }
  }
};
