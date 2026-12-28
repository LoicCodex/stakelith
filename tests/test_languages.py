"""The translations: each English sentence of the site exists in each language, with the same values."""
import ast
import json
import re
from html.parser import HTMLParser
from itertools import count
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
SITE = ROOT / "site"
LANGUAGES = {f.stem: json.loads(f.read_text(encoding="utf-8")) for f in sorted((SITE / "languages").glob("*.json"))}

# The same rules as in language.js
SILENT = {"script", "style", "svg", "pre", "code", "select"}
ATTRIBUTES = ("placeholder", "title", "aria-label", "alt")
VOID = {"br", "input", "img", "meta", "link", "hr"}


def simplify(sentence):
    return " ".join(sentence.split())


# --- The sentences of the pages -------------------------------------------------------

class Element:
    def __init__(self, tag="", attributes=(), parent=None):
        self.tag, self.attributes, self.parent, self.children = tag, dict(attributes), parent, []
        self.silent = tag in SILENT or self.attributes.get("translate") == "no"

    def as_sentence(self, numbers):
        """"See <a>the demo</a>" becomes "See <0>the demo</0>"."""
        sentence = ""
        for child in self.children:
            if isinstance(child, str):
                sentence += child
                continue
            number = next(numbers)
            inside = "" if child.silent else child.as_sentence(numbers)
            sentence += f"<{number}>{inside}</{number}>" if inside.strip() else f"<{number}/>"
        return sentence

    def sentences(self):
        if self.silent:
            return
        if any(isinstance(c, str) and c.strip() for c in self.children):
            yield simplify(self.as_sentence(count()))
        else:
            for child in self.children:
                if isinstance(child, Element):
                    yield from child.sentences()


class Page(HTMLParser):
    def __init__(self, file):
        super().__init__()
        self.root = self.here = Element()
        self.attributes = []
        self.feed(file.read_text(encoding="utf-8"))

    def handle_starttag(self, tag, attributes):
        element = Element(tag, attributes, self.here)
        self.attributes += [simplify(text) for name, text in attributes if name in ATTRIBUTES]
        self.here.children.append(element)
        if tag not in VOID:
            self.here = element

    def handle_endtag(self, tag):
        if tag not in VOID:
            self.here = self.here.parent

    def handle_data(self, text):
        self.here.children.append(text)


# --- The sentences of the scripts and of the Python program ---------------------------------

def sentences_of_script(script):
    """What is written in t`…` and tElements`…`. Each ${value} becomes {0}, {1}…"""
    for start in re.finditer(r"\bt(?:Elements)?`", script):
        sentence, i, numbers = "", start.end(), count()
        while script[i] != "`":
            if script.startswith("${", i):
                opened, i = 1, i + 2
                while opened:
                    opened += {"{": 1, "}": -1}.get(script[i], 0)
                    i += 1
                sentence += f"{{{next(numbers)}}}"
            else:
                sentence += script[i]
                i += 1
        yield simplify(sentence.replace("\\n", " "))


def as_sentence(node):
    """A Python text. f"{name} does not answer" becomes "{0} does not answer"."""
    if isinstance(node, ast.Constant):
        return simplify(str(node.value))
    numbers = count()
    return simplify("".join(v.value if isinstance(v, ast.Constant) else f"{{{next(numbers)}}}" for v in node.values))


PYTHON = [n for f in [*(ROOT / "staking").glob("*.py"), ROOT / "demo.py"]
          for n in ast.walk(ast.parse(f.read_text(encoding="utf-8")))]
PYTHON_TEXTS = {as_sentence(n) for n in PYTHON if isinstance(n, (ast.Constant, ast.JoinedStr))}
# The errors and the notes of the platforms are shown as is on the site
DISPLAYED = {as_sentence(a) for n in PYTHON
             if isinstance(n, ast.Call) and getattr(n.func, "id", "") in ("NetworkError", "NotFound", "HTTPException")
             for a in n.args if isinstance(a, ast.JoinedStr) or isinstance(getattr(a, "value", 0), str)}
DISPLAYED |= {as_sentence(v) for n in PYTHON if isinstance(n, ast.Dict)
              for k, v in zip(n.keys, n.values) if getattr(k, "value", "") == "note"}

SCRIPTS = [f for f in SITE.glob("*.js") if f.name != "language.js"]
ENGLISH = {s for f in SITE.glob("*.html") if f.name != "404.html"
           for page in [Page(f)] for s in [*page.attributes, *page.root.sentences()]}
ENGLISH |= {s for f in SCRIPTS for s in sentences_of_script(f.read_text(encoding="utf-8"))}


# --- The checks -------------------------------------------------------------------------------

@pytest.mark.parametrize("language", LANGUAGES)
def test_nothing_is_forgotten(language):
    translated = set(LANGUAGES[language]["texts"])
    assert not ENGLISH - translated, "to translate"
    assert not translated - ENGLISH, "no longer used"


@pytest.mark.parametrize("language", LANGUAGES)
def test_messages_of_the_program(language):
    translated = set(LANGUAGES[language]["messages"])
    assert not DISPLAYED - translated, "to translate"
    assert not translated - PYTHON_TEXTS, "no longer used"


def test_the_engine_of_the_site_speaks_like_the_program():
    """In site/engine/, an error or a step uses a sentence from Python, already translated."""
    errors = r'(?:NetworkError|NotFound|refuse|attempt|step =)[( ]*(["`])(.+?)\1'
    sentences = {re.sub(r"\$\{[^}]*\}", "{}", sentence) for f in (SITE / "engine").glob("*.js")
                 for _, sentence in re.findall(errors, f.read_text(encoding="utf-8"))}
    known = {re.sub(r"\{\d\}", "{}", sentence) for sentence in LANGUAGES["fr"]["messages"]}
    assert len(sentences) >= 10
    assert not {simplify(s) for s in sentences} - known


@pytest.mark.parametrize("language", LANGUAGES)
def test_same_values_and_same_tags(language):
    for part in LANGUAGES[language].values():
        for english, translation in part.items():
            landmarks = [sorted(re.findall(r"\{\d\}|</?\d+/?>", sentence)) for sentence in (english, translation)]
            assert landmarks[0] == landmarks[1], english


def test_the_menu_offers_these_languages():
    locales = re.search(r"LOCALES = \{(.*?)\}", (SITE / "language.js").read_text(encoding="utf-8"))[1]
    codes = re.findall(r"(\w+):", locales)
    assert codes[0] == "en" and set(codes[1:]) == set(LANGUAGES)
    assert re.search(r"languages = (\[.*?\])", (SITE / "boot.js").read_text(encoding="utf-8"))[1] == json.dumps(codes)
