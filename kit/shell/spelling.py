"""Is this an English word, and what could have been meant? Reads a Hunspell list (words/en_US.dic with its endings in
en_US.aff), nothing else: no server, no download. Part of the suite kit: change it there, never in one app.

    s = Spelling(folder)       reads the list (a third of a second), so make it when the first word is asked for
    s.right("walked")          True
    s.near("recieve")          ["receive", ...], five at most, the likeliest first

Covers what the English lists use: one ending and one beginning per word, REP, NOSUGGEST, ONLYINCOMPOUND. Another list can be
put beside it as long as its .aff uses single-letter flags."""
from __future__ import annotations

import re
import threading
import unicodedata
from pathlib import Path

LETTERS = "abcdefghijklmnopqrstuvwxyz'"


def plain(word: str) -> str:
    return word.replace("\u2019", "'").replace("\u2018", "'").strip("'")


def bare(word: str) -> str:
    """Without accents: the list has cafe, not caf\u00e9."""
    return "".join(c for c in unicodedata.normalize("NFD", word) if not unicodedata.combining(c))


class Spelling:
    def __init__(self, folder: Path, name: str = "en_US"):
        self.ends: dict[str, list] = {}  # what a word ends with -> [(flag, what it had instead, condition, mixes with a beginning)]
        self.starts: list = []
        self.swaps: list = []
        self.never = self.part = ""
        self._forms: dict[str, list] = {}
        self._lock = threading.Lock()
        rules = {}
        for line in (folder / f"{name}.aff").read_text(encoding="utf-8").splitlines():
            p = line.split()
            if len(p) < 2:
                continue
            if p[0] in ("SFX", "PFX") and len(p) == 4 and p[2] in "YN":
                rules[p[1]] = p[2] == "Y"
            elif p[0] in ("SFX", "PFX"):
                off, add = p[2].replace("0", ""), p[3].split("/")[0].replace("0", "")
                cond = p[4] if len(p) > 4 else "."
                if p[0] == "SFX":
                    self.ends.setdefault(add, []).append((p[1], off, re.compile(f"(?:{cond})$"), rules[p[1]]))
                else:
                    self.starts.append((p[1], off, add, re.compile(cond), rules[p[1]]))
            elif p[0] == "REP" and len(p) == 3:
                self.swaps.append((p[1], p[2].replace("_", " ")))
            elif p[0] == "NOSUGGEST":
                self.never = p[1]
            elif p[0] == "ONLYINCOMPOUND":
                self.part = p[1]
            elif p[0] == "FLAG":
                raise ValueError("this list's flags are not single letters")
        self.words: dict[str, str] = {}
        for line in (folder / f"{name}.dic").read_text(encoding="utf-8").splitlines()[1:]:
            word, _, flags = line.partition("/")
            word = word.strip()
            if word:
                self.words[word] = self.words.get(word, "") + flags.split()[0] if flags else self.words.get(word, "")
        self.longest = max(map(len, self.ends))

    # ---- right or wrong
    def _root(self, w: str) -> str | None:
        """The flags of the word this is or comes from, None when there is none."""
        f = self.words.get(w)
        if f is not None and not (self.part and self.part in f):
            return f
        for n in range(1, min(self.longest, len(w) - 1) + 1):
            for flag, off, cond, _x in self.ends.get(w[-n:], ()):
                stem = w[:-n] + off
                f = self.words.get(stem)
                if f and flag in f and cond.search(stem):
                    return f
        for flag, off, add, cond, mixes in self.starts:
            if w.startswith(add) and len(w) > len(add) + 1:
                rest = off + w[len(add):]
                f = self.words.get(rest)
                if f and flag in f and cond.match(rest):
                    return f
                for n in range(1, min(self.longest, len(rest) - 1) + 1) if mixes else ():
                    for end, gone, c2, both in self.ends.get(rest[-n:], ()):
                        stem = rest[:-n] + gone
                        f = self.words.get(stem)
                        if both and f and flag in f and end in f and c2.search(stem) and cond.match(stem):
                            return f
        return None

    def _any_case(self, w: str) -> str | None:
        ways = [w]
        if w.isupper():
            ways += [w.capitalize(), w.lower()]
            if "'" in w:  # O'BRIEN, CHAPTER'S
                ways += ["'".join(p.capitalize() for p in w.split("'")), w[:-2].capitalize() + w[-2:].lower()]
        elif w[:1].isupper() and w[1:] == w[1:].lower():
            ways.append(w.lower())
        return next((f for f in map(self._root, ways) if f is not None), None)

    def right(self, word: str) -> bool:
        w = plain(word)
        if len(w) < 2 or any(c.isdigit() or c in "_@/\\" for c in w):
            return True
        if any(self._any_case(x) is not None for x in dict.fromkeys((w, bare(w), "'" + w))):  # 'tis
            return True
        return "-" in w and all(self.right(p) for p in w.split("-"))

    # ---- what was meant
    def near(self, word: str, most: int = 5) -> list[str]:
        w = plain(word)
        low, out = w.lower(), []
        if not 2 <= len(w) <= 40:
            return []

        def add(x: str) -> None:
            if len(out) >= most:
                return
            for way in ([x] if " " in x else [x, x.capitalize(), x.upper()]):
                got = [self._root(p) for p in way.split(" ")]
                if all(f is not None and not (self.never and self.never in f) for f in got):
                    shown = way.upper() if w.isupper() and len(w) > 1 else way[:1].upper() + way[1:] if w[:1].isupper() else way
                    if "\u2019" in word:
                        shown = shown.replace("'", "\u2019")
                    if shown not in out and shown != w:
                        out.append(shown)
                    return
        add(low)  # paris
        cuts = [(low[:i], low[i:]) for i in range(len(low) + 1)]
        for a, b in cuts[1:-1]:  # dont
            add(a + "'" + b)
        for a, b in cuts:  # two letters the wrong way round
            if len(b) > 1 and b[0] != b[1]:
                add(a + b[1] + b[0] + b[2:])
        for wrong, meant in self.swaps:  # what people mix up; the list names it
            at = low.find(wrong)
            while at >= 0:
                add(low[:at] + meant + low[at + len(wrong):])
                at = low.find(wrong, at + 1)
        for a, b in cuts:  # a doubled letter too few or too many
            if b:
                add(a + b[0] + b)
                if a and a[-1] == b[0]:
                    add(a + b[1:])
        for a, b in cuts:
            for c in LETTERS:
                if b:
                    add(a + c + b[1:])
                add(a + c + b)
            if b:
                add(a + b[1:])
        for a, b in cuts[1:-1]:
            if len(a) > 1 and len(b) > 1:
                add(a + " " + b)
        if len(out) < most and len(low) > 4:
            far = sorted((d, abs(len(f) - len(low)), f) for f in self._starting(low[0]) if abs(len(f) - len(low)) <= 2 and (d := _apart(low, f, 2)) <= 2)
            for _d, _n, f in far:
                add(f)
        return out

    def _starting(self, letter: str) -> list[str]:
        """All words with their endings that start with this letter; kept, as the second question often comes soon."""
        with self._lock:
            if letter not in self._forms:
                seen = set()
                for w, flags in self.words.items():
                    if w[:1] != letter or (self.never and self.never in flags):
                        continue
                    if not (self.part and self.part in flags):
                        seen.add(w)
                    for end, rules in self.ends.items():
                        for flag, off, cond, _x in rules:
                            if flag in flags and end != "'s" and cond.search(w):
                                seen.add((w[:-len(off)] if off else w) + end)
                self._forms[letter] = sorted(seen)
            return self._forms[letter]


def _apart(a: str, b: str, limit: int) -> int:
    """How many letters differ (one too many, too few, another one, two the wrong way round), counted up to limit + 1."""
    while a and b and a[-1] == b[-1]:
        a, b = a[:-1], b[:-1]
    old, now = [], list(range(len(b) + 1))
    for i, x in enumerate(a, 1):
        older, old, now = old, now, [i]
        for j, y in enumerate(b, 1):
            d = min(old[j] + 1, now[j - 1] + 1, old[j - 1] + (x != y))
            if i > 1 and j > 1 and x == b[j - 2] and a[i - 2] == y:
                d = min(d, older[j - 2] + 1)
            now.append(d)
        if min(now) > limit:
            return limit + 1
    return now[-1]
