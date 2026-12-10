#!/usr/bin/env python3
"""Print Windows imports that the local system DLL does not export.

The OpenBox test process exits with STATUS_ENTRYPOINT_NOT_FOUND when one
imported function is missing. This names that function instead of only
showing the exit code.
"""

import ctypes
import struct
import sys
from pathlib import Path


def u16(data, offset):
    return struct.unpack_from("<H", data, offset)[0]


def u32(data, offset):
    return struct.unpack_from("<I", data, offset)[0]


def u64(data, offset):
    return struct.unpack_from("<Q", data, offset)[0]


class PE:
    def __init__(self, data):
        self.data = data
        pe = u32(data, 0x3C)
        if data[pe : pe + 4] != b"PE\0\0":
            raise SystemExit("not a PE file")
        coff = pe + 4
        self.sections = []
        count = u16(data, coff + 2)
        optional = u16(data, coff + 16)
        opt = coff + 20
        if u16(data, opt) != 0x20B:
            raise SystemExit("expected a 64-bit PE")
        self.opt = opt
        directories = u32(data, opt + 108)
        self.dir_count = directories
        start = opt + optional
        for index in range(count):
            off = start + index * 40
            self.sections.append(
                (
                    u32(data, off + 12),
                    u32(data, off + 8),
                    u32(data, off + 20),
                    u32(data, off + 16),
                )
            )

    def rva_to_off(self, rva):
        for virtual, virtual_size, raw, raw_size in self.sections:
            span = max(virtual_size, raw_size)
            if virtual <= rva < virtual + span:
                return raw + (rva - virtual)
        raise SystemExit(f"RVA {rva:#x} is not in a section")

    def cstr(self, offset):
        end = self.data.index(b"\0", offset)
        return self.data[offset:end]

    def directory(self, index):
        if index >= self.dir_count:
            return 0
        return u32(self.data, self.opt + 112 + index * 8)

    def names_at(self, rva):
        if rva == 0:
            return []
        offset = self.rva_to_off(rva)
        names = []
        while True:
            value = u64(self.data, offset)
            if value == 0:
                break
            if value & (1 << 63):
                names.append("#" + str(value & 0xFFFF))
            else:
                name_at = self.rva_to_off(value & 0x7FFFFFFFFFFFFFFF) + 2
                names.append(self.cstr(name_at).decode("ascii", "replace"))
            offset += 8
        return names

    def imports(self):
        found = []
        import_rva = self.directory(1)
        if import_rva:
            offset = self.rva_to_off(import_rva)
            while True:
                lookup = u32(self.data, offset)
                name_rva = u32(self.data, offset + 12)
                if lookup == 0 and name_rva == 0:
                    break
                dll = self.cstr(self.rva_to_off(name_rva)).decode("ascii", "replace")
                found.append((dll, self.names_at(lookup)))
                offset += 20
        delay_rva = self.directory(13)
        if delay_rva:
            offset = self.rva_to_off(delay_rva)
            while True:
                name_rva = u32(self.data, offset + 4)
                lookup = u32(self.data, offset + 16)
                if name_rva == 0:
                    break
                dll = self.cstr(self.rva_to_off(name_rva)).decode("ascii", "replace")
                found.append((dll + " (delay)", self.names_at(lookup)))
                offset += 32
        return found


def missing_symbols(exe):
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    load_library = kernel32.LoadLibraryW
    load_library.argtypes = [ctypes.c_wchar_p]
    load_library.restype = ctypes.c_void_p
    get_proc = kernel32.GetProcAddress
    get_proc.argtypes = [ctypes.c_void_p, ctypes.c_char_p]
    get_proc.restype = ctypes.c_void_p

    missing = []
    for dll, symbols in PE(Path(exe).read_bytes()).imports():
        loaded = load_library(dll.removesuffix(" (delay)"))
        if not loaded:
            missing.append(f"{dll}: could not load")
            continue
        for name in symbols:
            if name.startswith("#"):
                continue
            if not get_proc(loaded, name.encode("ascii")):
                missing.append(f"{dll}: {name}")
    return missing


def main():
    root = Path(sys.argv[1] if len(sys.argv) > 1 else "src-tauri/target/debug")
    exes = [path for path in root.rglob("*.exe") if "openbox_lib" in path.name]
    if not exes:
        raise SystemExit(f"no openbox_lib test exe under {root}")
    exe = max(exes, key=lambda path: path.stat().st_mtime)
    print(f"checking {exe}")
    missing = missing_symbols(exe)
    if not missing:
        print("all named imports exist")
        return 0
    print("missing entry points:")
    for item in missing:
        print(f"  {item}")
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
