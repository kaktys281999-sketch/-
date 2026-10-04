"""Знак приложения «Финансы»: куб F I N по геометрии знака ERG.

Геометрия та же, что в Moe-portfolio/_бренд/svg/erg-cube-*.svg: поле 200x200,
три грани изометрией 30 градусов, на каждой грани сетка 100x100, штрих 24,
буквы залиты до внешних рёбер, у боковых граней щель 10 от верхней грани и от
центрального ребра. Как у «Дня» (D E N): первая буква слева, вторая сверху,
третья справа. Здесь F слева, I сверху, N справа.
"""
from PIL import Image, ImageDraw

# матрицы граней из erg-cube-*.svg: (a, b, c, d, e, f) → x' = a*x + c*y + e, y' = b*x + d*y + f
TOP = (0.866, 0.5, -0.866, 0.5, 100, 0)
LEFT = (0.866, 0.5, 0, 1, 13.4, 50)
RIGHT = (0.866, -0.5, 0, 1, 100, 100)

def rect(x, y, w, h):
    return [(x, y), (x + w, y), (x + w, y + h), (x, y + h)]

# Буквы в координатах грани 100x100
LETTERS = {
    # F на левой грани: как E у ERG без нижней перекладины
    "LEFT": [rect(0, 10, 24, 90), rect(0, 10, 92, 24), rect(0, 43, 78, 24)],
    # I на верхней грани: ствол по оси y грани (как ствол R у ERG) и засечки по краям
    "TOP": [rect(0, 0, 100, 24), rect(38, 24, 24, 52), rect(0, 76, 100, 24)],
    # N на правой грани: стволы и диагональ толщиной 24 по нормали
    "RIGHT": [
        rect(10, 10, 24, 90),
        rect(76, 10, 24, 90),
        [(34, 10), (58, 10), (76, 64), (76, 100), (52, 100), (34, 46)],
    ],
}
FACES = {"TOP": TOP, "LEFT": LEFT, "RIGHT": RIGHT}

def apply(m, pts):
    a, b, c, d, e, f = m
    return [(a * x + c * y + e, b * x + d * y + f) for x, y in pts]

def svg(face_colors, tile=None, pad=0.0, rx=0.0, size=200):
    """SVG знака. pad — доля поля под отступ вокруг куба (для плитки)."""
    parts = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {size} {size}" width="{size}" height="{size}">']
    if tile:
        parts.append(f'<rect width="{size}" height="{size}" rx="{rx}" fill="{tile}"/>')
    s = (1 - 2 * pad) * size / 200
    off = pad * size
    parts.append(f'<g transform="translate({off:.2f},{off:.2f}) scale({s:.4f})">')
    for face in ("TOP", "LEFT", "RIGHT"):
        m = FACES[face]
        mat = "matrix(" + ",".join(str(v) for v in m) + ")"
        shapes = []
        for poly in LETTERS[face]:
            pts = " ".join(f"{x:g},{y:g}" for x, y in poly)
            shapes.append(f'<polygon points="{pts}"/>')
        parts.append(f'<g transform="{mat}" fill="{face_colors[face]}">' + "".join(shapes) + "</g>")
    parts.append("</g></svg>")
    return "".join(parts)

def png(path, size, face_colors, tile=None, pad=0.0, radius=0.0, ss=4):
    W = size * ss
    im = Image.new("RGBA", (W, W), (0, 0, 0, 0))
    dr = ImageDraw.Draw(im)
    if tile:
        dr.rounded_rectangle([0, 0, W - 1, W - 1], radius=int(radius * W), fill=tile)
    s = (1 - 2 * pad) * W / 200
    off = pad * W
    for face in ("TOP", "LEFT", "RIGHT"):
        for poly in LETTERS[face]:
            pts = [(off + x * s, off + y * s) for x, y in apply(FACES[face], poly)]
            dr.polygon(pts, fill=face_colors[face])
    im = im.resize((size, size), Image.LANCZOS)
    if tile:
        # на плитке прозрачности нет, iPhone и маскируемая иконка ждут сплошной PNG
        im = im.convert("RGB")
    im.save(path)

if __name__ == "__main__":
    # Запуск из корня репозитория: python3 scripts/fin-mark.py
    # Плитка тёмно-синяя, как фон приложения (--fin-bg тёмной темы). Так знак не
    # путается с «Днём» (белый куб на синем) и с ERG (голый синий куб): по правилу
    # ЗНАК.md продуктовый знак отличается не только буквами.
    # Грани тональным синим ERG для тёмного фона (tokens.json, color.mark.tonalDark).
    # Тональный знак только от 48px (правило tonal_mark_min_px), мельче одноцветный.
    NAVY = "#000814"
    TONAL_DARK = {"TOP": "#8FBAFF", "LEFT": "#477EF5", "RIGHT": "#1F5AC7"}
    MONO_DARK = {k: "#477EF5" for k in FACES}
    MONO_LIGHT = {k: "#2563EB" for k in FACES}
    png("public/icon-512.png", 512, TONAL_DARK, tile=NAVY, pad=0.18)
    png("public/icon-192.png", 192, TONAL_DARK, tile=NAVY, pad=0.18)
    # маскируемая: содержимое в безопасной зоне, круг 80% от стороны
    png("public/icon-maskable.png", 512, TONAL_DARK, tile=NAVY, pad=0.25)
    # iPhone берёт только PNG без прозрачности, углы скругляет сам
    png("app/apple-icon.png", 180, TONAL_DARK, tile=NAVY, pad=0.18)
    # вкладка браузера: мелко, поэтому одноцветный куб на скруглённой плитке
    open("app/icon.svg", "w").write(svg(MONO_DARK, tile=NAVY, pad=0.14, rx=44))
    # знак в шапке приложения, прозрачный, под светлую и тёмную тему
    open("public/mark.svg", "w").write(svg(MONO_LIGHT))
    open("public/mark-dark.svg", "w").write(svg(MONO_DARK))
    print("знак собран")
