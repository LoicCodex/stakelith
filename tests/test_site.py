"""The pages of the site: the same landmarks everywhere, no broken link, nothing loaded from elsewhere."""
import re
from pathlib import Path

import pytest

SITE = Path(__file__).resolve().parent.parent / "site"
PAGES = sorted(set(SITE.glob("*.html")) - {SITE / "404.html"})


def read(page):
    return page.read_text(encoding="utf-8")


def block(text, tag):
    """A block without the mark of the current page, to compare one page with another."""
    return re.search(rf"<{tag}.*?</{tag}>", text, re.S)[0].replace(' aria-current="page"', "")


@pytest.mark.parametrize("tag", ["header", "footer"])
def test_same_header_and_same_footer_everywhere(tag):
    assert len({block(read(page), tag) for page in PAGES}) == 1


@pytest.mark.parametrize("page", PAGES, ids=lambda p: p.name)
def test_internal_links(page):
    for link in re.findall(r'(?:href|src)="([^"]+)"', read(page)):
        if link.startswith(("https://", "mailto:")):
            continue
        file, _, anchor = link.partition("#")
        target = SITE / (file.split("?")[0] or page.name) if file != "./" else SITE / "index.html"
        assert target.exists(), f"{page.name} points to {link}"
        if anchor:
            assert f'id="{anchor}"' in read(target), f"{page.name} points to {link}, which does not exist"


def test_the_former_names_of_the_pages_still_work():
    """Two pages had French names: 404.html sends their visitors to the right place."""
    renamed = dict(re.findall(r'"([\w.]+)": "([\w.]+)"', read(SITE / "404.html")))
    assert len(renamed) == 2
    assert all((SITE / new).exists() and not (SITE / old).exists() for old, new in renamed.items())


@pytest.mark.parametrize("page", PAGES, ids=lambda p: p.name)
def test_nothing_comes_from_elsewhere(page):
    """A script, a font or an image from another site would make it possible to track visitors."""
    assert not re.findall(r'<(?:script|link|img|iframe)[^>]+(?:src|href)="(?:https?:)?//', read(page))


@pytest.mark.parametrize("file", [*SITE.rglob("*.js"), *PAGES], ids=lambda p: p.name)
def test_html_is_never_injected(file):
    """The name of a validator is chosen by a stranger: we always display it as text."""
    assert not re.search(r"innerHTML|outerHTML|insertAdjacentHTML|document\.write", read(file))
