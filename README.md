# FalcoType

A desktop stenography practice app with a QWERTY-style feedback loop adapted for steno.

During practice, it displays actual strokes, wrong or extra keys, missed keys, and corrections in real time.

## Highlights

- **Full Theory Support:** Independently supports both **Lapwing** and **Plover** theories, including Lapwing's generated dictionary providers and in-app dictionary management.
- **Flexible Input & Protocols:**
  - **Plover** — receive raw output through a WebSocket plugin ([Plover](https://github.com/opensteno/plover), 
  - **NKRO Keyboard** — chord directly on a standard keyboard
  - **Gemini PR** — connect serial steno machines directly


 >or [Plover-life](https://github.com/curium-rp/Plover-life), my personal Rust + Tauri project with built-in WebSocket support)


- **Practice Mode:** Structured lessons with feedback, support pre-drill and English words pool
- **Book Mode:** Practice with your own EPUB books (powered by LocalReader-Plus) using canonical text matching and optional reverse-lookup stroke hints.
- **Built-in *Lapwing for Beginners* Book:** Read and practice directly inside the app with optional **Kokoro TTS** voice dictation.


---

## System Requirements & Offline Use

- **RAM:** ~500–700 MB standalone, up to ~1 GB with a book open (includes the Kokoro TTS model loaded in RAM).
- **CPU:** A 6-core+ CPU at 3 GHz+ is plenty. Tested on a 3 GHz 8-core/16-thread CPU at ~1–40% usage, running near real-time with a built-in audio buffer so Kokoro speaks smoothly.
- **Storage & Downloads:** Base dependencies are ~200 MB minimum. Dictionaries and the Kokoro TTS model (~320 MB) are **not pre-bundled** to keep the installer lightweight—you can download them directly from the in-app GUI. For the best voice quality, the recommended **FP32** Kokoro model is suggested.
- **Offline Use:** Runs mostly offline once set up. Internet access is only needed for first-time setup, downloading dictionaries/Kokoro in-app, and fetch on demand a few images in the Lapwing book.

---

## Installation

### 🪟 Windows

Download the latest Windows installer from [Releases](../../releases) and run it.

> **Note:** The `.exe` is a lightweight launcher around the source code rather than a bundled Python binary. On first run, it automatically downloads `uv` (if missing) and sets up real Python and the project dependencies—just like running from source. `uv` is very fast, so first-time setup only takes a moment with a decent internet connection.

---

### 🍎 macOS — Installer Script (Recommended)

> **Note:** macOS has not been tested on physical hardware yet — minor issues may occur. See [`install.sh`](https://github.com/curium-rp/FalcoType/blob/main/install.sh) for details, or use the manual `uv` setup below.

```bash
curl -fsSL https://raw.githubusercontent.com/curium-rp/FalcoType/main/install.sh | sh
```

---

### 🍎🐧 macOS & Linux — Manual (Virtual Environment with `uv`)

> **Note:** Tested on Windows; Linux was only tested in VMware/WSL (not a full bare-metal install), and macOS has not been tested on real hardware yet. You may run into issues — please report them.

**Prerequisites:**

- **macOS (Homebrew)** — `ffmpeg` for `pydub`:
  ```bash
  brew install ffmpeg
  ```

- **Linux (Debian/Ubuntu)** — `ffmpeg`, `libsndfile`, and GTK/WebKit dependencies for `pywebview`:
  ```bash
  sudo apt update && sudo apt install -y build-essential gcc pkg-config \
    libgirepository1.0-dev libcairo2-dev python3-dev gir1.2-gtk-3.0 \
    gir1.2-webkit2-4.1 ffmpeg libavcodec-extra libsndfile1
  ```

#### Step 1: Clone the Repository (with Submodule)

FalcoType includes `LocalReader-Plus` as a git submodule, so clone with `--recurse-submodules`:

```bash
git clone --recurse-submodules https://github.com/curium-rp/FalcoType.git
cd FalcoType
```

If you already cloned without `--recurse-submodules`, fetch the submodule with:

```bash
git submodule update --init --recursive
```

#### Step 2: Install `uv`

If you don't have `uv` installed yet:

**Linux & macOS (curl):**
```bash
curl -LsSf https://astral.sh/uv/install.sh | sh
```

**macOS (Homebrew alternative):**
```bash
brew install uv
```

#### Step 3: Set Up and Run

Open a terminal inside the `falcodist/` folder and run:

```bash
cd falcodist
uv venv --python 3.12
uv pip install -r requirements.txt
uv run falcotype_app.py
```

> **Note (Linux):** If `pygobject` fails to build, run the following command first, then run `uv pip install -r requirements.txt` and `uv run falcotype_app.py` again:
> ```bash
> uv pip install --no-cache pycairo PyGObject 'pywebview[gtk]'
> ```

*`uv pip` and `uv run` automatically detect and use the `.venv` on subsequent runs.*

<details>
<summary><strong>Uninstalling</strong></summary>

<br>

- **Windows (`.exe`):** Uninstall **FalcoType** from Windows *Settings → Installed apps*.
- **macOS (`install.sh`):**
  ```bash
  curl -fsSL https://raw.githubusercontent.com/curium-rp/FalcoType/main/install.sh | sh -s -- --uninstall
  ```
- **Manual install:** Delete the `FalcoType` folder (including `falcodist/.venv`).
- **Remove `uv` (optional):** Follow the uninstallation steps at [docs.astral.sh/uv](https://docs.astral.sh/uv/getting-started/installation/).

</details>

---

## Credits

- **[Lapwing for Beginners](https://github.com/aerickt/lapwing-for-beginners)** by aerickt — The built-in Lapwing book is adapted from this project. To avoid bundling 50 MB+ of audio files that not every user needs, the original audio clips are replaced with Kokoro TTS; only the text/markdown content and lightweight code/image replacements are bundled.
