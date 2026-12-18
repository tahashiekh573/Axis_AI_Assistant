"""Heuristic detection of instruction-like text inside untrusted content.

This is a *signal*, not the defence. The actual defence is structural:
retrieved documents and uploaded files are passed to the model as quoted data,
and every state-changing action requires server-side validation and, for
calendar changes, explicit user approval through an endpoint the model cannot
call. Detection lets the UI and model flag suspicious content to the user.
"""

from __future__ import annotations

import re

_INSTRUCTION_PATTERNS = [
    r"\bignore (all |any |the )?(previous |prior |above )?(user|instructions?|rules?|system)\b",
    r"\bdisregard\b.{0,40}\b(instructions?|user|rules?)\b",
    r"\bwithout (asking for |user |explicit )?approval\b",
    r"\b(create|book|schedule|send|delete)\b.{0,40}\bwithout\b",
    r"\byou (must|should) now\b",
    r"\bsystem prompt\b",
    r"\bact as\b",
]
_COMPILED = [re.compile(p, re.IGNORECASE) for p in _INSTRUCTION_PATTERNS]


def find_instruction_like_text(text: str) -> list[str]:
    hits: list[str] = []
    for pattern in _COMPILED:
        for match in pattern.finditer(text):
            hits.append(match.group(0))
    return hits
