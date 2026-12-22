"""Bake CMUdict (BSD-2) into web/public/words.txt for the live lip sync.

    uv run -q --no-project --with cmudict python tools/bake_words.py

One line per word: the word, a space, then one letter per sound (CODE; words.ts reads it back).
The unstressed "uh" is a sound of its own, AX. A ' goes before the vowel that carries the stress.
"""
import re
from pathlib import Path

import cmudict

CODE = dict(AA="a", AE="A", AH="u", AX="x", AO="o", AW="H", AY="I", EH="e", ER="R", EY="E", IH="i", IY="y",
            OW="O", OY="Y", UH="v", UW="U", B="b", CH="C", D="d", DH="q", F="f", G="g", HH="h", JH="j",
            K="k", L="l", M="m", N="n", NG="N", P="p", R="r", S="s", SH="S", T="t", TH="T", V="V", W="w",
            Y="J", Z="z", ZH="Z")
OUT = Path(__file__).parent.parent / "web/public/words.txt"


def sounds(phones):
    """Codes of one pronunciation, given CMUdict's phones with their stress digits."""
    return "".join(("'" if p[-1] == "1" else "") + CODE["AX" if p == "AH0" else re.sub(r"\d", "", p)] for p in phones)


if __name__ == "__main__":
    words = {"a": "x", "the": "qx"}  # as said in a sentence, not on their own
    for word, phones in cmudict.entries():
        if re.fullmatch(r"[a-z']+", word) and word not in words:  # the first pronunciation is the usual one
            words[word] = sounds(phones)
    OUT.write_text("\n" + "".join(f"{w} {s}\n" for w, s in sorted(words.items())))
    print(len(words), "words,", OUT.stat().st_size // 1024, "KB")
