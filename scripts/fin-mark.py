# -*- coding: utf-8 -*-
"""Знак приложения, FIN в геометрии знака ERG «кончик ручки». Буквы сходятся к шарику, все линии идут в одну точку.
Прежний знак, куб F I N, снят вместе с кубом ERG (24.12.2026). Знак ERG здесь не рисуется, он берётся файлом из ERG-stil.

  python3 scripts/fin-mark.py      public/mark.svg, public/mark-dark.svg, app/icon.svg. Картинки значков из них печатает scripts/fin-znachki.mjs"""
from pathlib import Path

INK, PAPER = "#1711a8", "#f7f8fd"


def fin(x0, y0, vx, F, I, N, zazor):
    """плоские буквы высотой 2*y0, сжатые к точке (vx, 0). F, I, N это ширины букв"""
    p = lambda x, y: f"{x:.1f} {y * (vx - x) / (vx - x0):.1f}"
    T, B = -y0, y0
    s = F * .46                                     # стойка F, как у E знака
    a, b = T * .47, T * .215                        # верхняя полоса до a, средняя от b до -b
    f = [(x0, T), (x0 + F, T), (x0 + F, a), (x0 + s, a), (x0 + s, b), (x0 + F * .93, b), (x0 + F * .93, -b), (x0 + s, -b), (x0 + s, B), (x0, B)]
    x1 = x0 + F + zazor
    i = [(x1, T), (x1 + I, T), (x1 + I, B), (x1, B)]
    x2 = x1 + I + zazor * .86
    st, d = N * .295, N * .335
    y1 = y0 * .36
    n = [(x2, T), (x2 + d, T), (x2 + N - st, y1), (x2 + N - st, T), (x2 + N, T), (x2 + N, B), (x2 + N - d, B), (x2 + st, -y1), (x2 + st, B), (x2, B)]
    return "".join("M" + "L".join(p(x, y) for x, y in q) + "Z" for q in (f, i, n))


# лёжа, для шапки. поля как у erg-lezha
LEZHA = fin(-1000, 290, 84, 330, 134, 306, 28)
# для значка приложения, короче и выше, поля как у prilozhenie.svg знака ERG
ZNACH = fin(-940, 330, 300, 276, 116, 274, 44)
svg = lambda cvet: f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="-1000 -290 1110 580" width="111" height="58"><g fill="{cvet}"><path d="{LEZHA}"/><circle r="110"/></g></svg>\n'
Path("public/mark.svg").write_text(svg(INK), encoding="utf-8")
Path("public/mark-dark.svg").write_text(svg(PAPER), encoding="utf-8")
Path("app/icon.svg").write_text(f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><path fill="{INK}" d="M0 0h16v16H0z"/><path fill="{PAPER}" d="M1 2l7 2v2H4v1h4v2H4v4.14L1 14z"/><circle cx="12" cy="8" r="3" fill="{PAPER}"/></svg>\n', encoding="utf-8")
Path("scripts/znachok.svg").write_text(f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="-1126.6 -717.6 1435.1 1435.1"><path fill="{INK}" d="M-1200-800h1600v1600h-1600z"/><g fill="{PAPER}"><path d="{ZNACH}"/><circle r="122"/></g></svg>\n', encoding="utf-8")
print("знак, значок вкладки и основа значка приложения собраны")
