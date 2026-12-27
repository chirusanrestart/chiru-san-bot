#!/usr/bin/env python3
import pathlib
import struct
import sys

if len(sys.argv) != 3:
    raise SystemExit("usage: embed_spirv.py input.spv output.h")

source = pathlib.Path(sys.argv[1])
target = pathlib.Path(sys.argv[2])
data = source.read_bytes()
if not data or len(data) % 4:
    raise SystemExit("invalid SPIR-V: empty data or byte length not divisible by four")

words = struct.unpack("<" + "I" * (len(data) // 4), data)
lines = [
    "#pragma once",
    "#include <cstdint>",
    "",
    "static constexpr std::uint32_t kResizeShaderSpv[] = {"
]
for offset in range(0, len(words), 8):
    values = ", ".join(f"0x{word:08x}u" for word in words[offset:offset + 8])
    lines.append("    " + values + ",")

lines.extend(["};", ""])
target.parent.mkdir(parents=True, exist_ok=True)
target.write_text("\n".join(lines), encoding="utf-8")
print(f"Embedded {len(data)} SPIR-V bytes into {target}")
