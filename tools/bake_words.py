"""Bake CMUdict (BSD-2) into web/public/words.txt for the live lip sync.

    uv run -q --no-project --with cmudict python tools/bake_words.py

One line per word: the word, a space, then one letter per mouth sound (CODE).
Diphthongs become their two mouth positions, as in film/phones.py.
"""
import re
from pathlib import Path

import cmudict

CODE = dict(AA="a", AE="A", AH="u", AO="o", EH="e", IH="i", IY="I", UH="v", UW="U", W="w", R="r", SH="c",
            S="s", Z="z", TH="t", DH="d", T="T", D="D", N="n", L="l", K="k", G="g", NG="G", P="p", B="b",
            M="m", F="f", V="V")
SPLIT = dict(OW="AO UW", AW="AA UW", AY="AA IH", EY="EH IY", OY="AO IH", ER="R", CH="SH", JH="SH", ZH="SH",
             HH="", Y="IY")
OUT = Path(__file__).parent.parent / "web/public/words.txt"

words = {}
for word, phones in cmudict.entries():
    if re.fullmatch(r"[a-z']+", word) and word not in words:  # the first pronunciation is the usual one
        plain = [re.sub(r"\d", "", p) for p in phones]
        words[word] = "".join(CODE[q] for p in plain for q in SPLIT.get(p, p).split())
words = {w: s for w, s in words.items() if s}
OUT.write_text("\n" + "".join(f"{w} {s}\n" for w, s in sorted(words.items())))
print(len(words), "words,", OUT.stat().st_size // 1024, "KB")
