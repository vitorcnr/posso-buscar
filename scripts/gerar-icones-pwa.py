#!/usr/bin/env python3
"""Gera icons/icon-180.png, icon-192.png e icon-512.png com Pillow,
reproduzindo o desenho de icons/icon.svg (gradiente bege, pin azul,
coração bege, círculos translúcidos e brilhos).

Uso: python3 scripts/gerar-icones-pwa.py   (precisa de Pillow)

Os PNGs são binários e não entram no commit manual: quem gera e commita
é o workflow .github/workflows/icones-pwa.yml quando o icon.svg ou este
script mudam na main. Rodar localmente também funciona (referência).
O fundo é quadrado cheio (sem cantos transparentes) para servir de
ícone maskable e de apple-touch-icon; o sistema aplica a máscara.
"""
from pathlib import Path

from PIL import Image, ImageDraw

RAIZ = Path(__file__).resolve().parent.parent
ICONES = RAIZ / "icons"
TAMANHOS = (180, 192, 512)

# Desenha grande (viewBox 512 x escala) e reduz, para suavizar as bordas.
ESCALA = 4
LADO = 512 * ESCALA


def cor(hexadecimal: str) -> tuple[int, int, int]:
    h = hexadecimal.lstrip("#")
    return tuple(int(h[i : i + 2], 16) for i in (0, 2, 4))  # type: ignore[return-value]


def gradiente_diagonal(inicio: str, fim: str) -> Image.Image:
    """Gradiente linear de (0,0) para (512,512), como o linearGradient do SVG."""
    c1, c2 = cor(inicio), cor(fim)
    pequeno = 256
    img = Image.new("RGB", (pequeno, pequeno))
    px = img.load()
    for y in range(pequeno):
        for x in range(pequeno):
            t = (x + y) / (2 * (pequeno - 1))
            px[x, y] = tuple(round(a + (b - a) * t) for a, b in zip(c1, c2))
    return img.resize((LADO, LADO), Image.BILINEAR).convert("RGBA")


def p(*pontos: float) -> list[float]:
    return [v * ESCALA for v in pontos]


def desenhar() -> Image.Image:
    img = gradiente_diagonal("#fffaf0", "#f3ead9")
    camada = Image.new("RGBA", (LADO, LADO), (0, 0, 0, 0))
    d = ImageDraw.Draw(camada)

    # Círculos decorativos translúcidos (cx, cy, r, opacidade do SVG).
    for cx, cy, r, opacidade in ((96, 104, 34, 0.14), (428, 150, 20, 0.18), (408, 404, 28, 0.12)):
        alfa = round(255 * opacidade)
        d.ellipse(p(cx - r, cy - r, cx + r, cy + r), fill=(37, 99, 168, alfa))

    pin = (*cor("#2563a8"), 255)
    # Pin-balão azul sobre bege: círculo (centro 256,210, raio 138) + ponta até (256,442).
    d.ellipse(p(256 - 138, 210 - 138, 256 + 138, 210 + 138), fill=pin)
    d.polygon([tuple(p(150, 300)), tuple(p(362, 300)), tuple(p(256, 442))], fill=pin)

    # Coração bege no centro do pin: dois lóbulos + ponta inferior (256,292).
    azul = (*cor("#fffaf0"), 255)
    d.ellipse(p(182, 150, 256, 224), fill=azul)
    d.ellipse(p(256, 150, 330, 224), fill=azul)
    d.polygon([tuple(p(188, 205)), tuple(p(324, 205)), tuple(p(256, 292))], fill=azul)

    # Brilhos de 4 pontas (paths do SVG), azuis translúcidos.
    for cx, cy, raio, cintura in ((125, 325, 25, 7), (397, 286, 18, 5)):
        estrela = [
            (cx, cy - raio), (cx + cintura, cy - cintura),
            (cx + raio, cy), (cx + cintura, cy + cintura),
            (cx, cy + raio), (cx - cintura, cy + cintura),
            (cx - raio, cy), (cx - cintura, cy - cintura),
        ]
        d.polygon([tuple(p(x, y)) for x, y in estrela], fill=(37, 99, 168, 140))

    img.alpha_composite(camada)
    return img


def main() -> None:
    ICONES.mkdir(parents=True, exist_ok=True)
    desenho = desenhar()
    for tamanho in TAMANHOS:
        destino = ICONES / f"icon-{tamanho}.png"
        desenho.resize((tamanho, tamanho), Image.LANCZOS).convert("RGB").save(
            destino, optimize=True
        )
        print(f"icons/icon-{tamanho}.png ({tamanho}x{tamanho})")


if __name__ == "__main__":
    main()
