"""Check both Windows executables without changing either file."""
from pathlib import Path
import sys


def compare(standalone, installed):
    if installed == standalone:
        return
    # Tauri restores UNK in the build output after embedding NSS in the NSIS payload.
    marker = b"__TAURI_BUNDLE_TYPE_VAR_"
    before, after = marker + b"UNK", marker + b"NSS"
    if standalone.count(before) != 1 or standalone.replace(before, after, 1) != installed:
        raise ValueError("Unexpected difference between standalone and installed executable")


if __name__ == "__main__":
    compare(Path(sys.argv[1]).read_bytes(), Path(sys.argv[2]).read_bytes())
    print("Standalone and installed Windows builds verified")
