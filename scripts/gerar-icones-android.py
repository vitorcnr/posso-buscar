#!/usr/bin/env python3
"""Gera os ícones Android (launcher, round, adaptive foreground e ícone de
notificação do plugin de localização) a partir de icons/icon-512.png.

Uso: python3 scripts/gerar-icones-android.py   (precisa de Pillow)
Os PNGs gerados em android/app/src/main/res/ são binários e NÃO são
commitados (.gitignore): o workflow android-apk.yml roda este script
(antes, scripts/gerar-icones-pwa.py garante o icons/icon-512.png) a
cada build. Rodar localmente só é preciso para build manual do APK.
"""
from pathlib import Path

from PIL import Image, ImageDraw

RAIZ = Path(__file__).resolve().parent.parent
RES = RAIZ / "android/app/src/main/res"
ORIGEM = Image.open(RAIZ / "icons/icon-512.png").convert("RGBA")

# densidades: pasta -> tamanho do ic_launcher (48dp) / foreground (108dp)
DENSIDADES = {
    "mdpi": (48, 108),
    "hdpi": (72, 162),
    "xhdpi": (96, 216),
    "xxhdpi": (144, 324),
    "xxxhdpi": (192, 432),
}


def mascara_circular(tamanho: int) -> Image.Image:
    m = Image.new("L", (tamanho, tamanho), 0)
    ImageDraw.Draw(m).ellipse((0, 0, tamanho - 1, tamanho - 1), fill=255)
    return m


def mascara_arredondada(tamanho: int, raio_frac: float = 0.22) -> Image.Image:
    m = Image.new("L", (tamanho, tamanho), 0)
    ImageDraw.Draw(m).rounded_rectangle(
        (0, 0, tamanho - 1, tamanho - 1), radius=int(tamanho * raio_frac), fill=255
    )
    return m


for densidade, (launcher, foreground) in DENSIDADES.items():
    pasta = RES / f"mipmap-{densidade}"
    pasta.mkdir(parents=True, exist_ok=True)

    icone = ORIGEM.resize((launcher, launcher), Image.LANCZOS)
    icone.save(pasta / "ic_launcher.png")

    redondo = icone.copy()
    redondo.putalpha(mascara_circular(launcher))
    redondo.save(pasta / "ic_launcher_round.png")

    # Adaptive icon: fundo é a cor ic_launcher_background (#f3ead9, bege principal);
    # o foreground entra reduzido (~72%) para o pin caber na zona segura.
    camada = Image.new("RGBA", (foreground, foreground), (0, 0, 0, 0))
    interno = int(foreground * 0.72)
    desenho = ORIGEM.resize((interno, interno), Image.LANCZOS)
    desenho.putalpha(mascara_arredondada(interno))
    pos = (foreground - interno) // 2
    camada.paste(desenho, (pos, pos), desenho)
    camada.save(pasta / "ic_launcher_foreground.png")
    print(f"mipmap-{densidade}: launcher {launcher}px, foreground {foreground}px")

# Ícone de notificação (silhueta branca com fundo transparente, 24dp):
# pin branco com coração vazado, como no ícone do app.
for densidade, tamanho in {
    "mdpi": 24,
    "hdpi": 36,
    "xhdpi": 48,
    "xxhdpi": 72,
    "xxxhdpi": 96,
}.items():
    pasta = RES / f"drawable-{densidade}"
    pasta.mkdir(parents=True, exist_ok=True)
    escala = 8  # desenha grande e reduz, para suavizar as bordas
    t = tamanho * escala
    img = Image.new("RGBA", (t, t), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    # pin: círculo + ponta
    d.ellipse((t * 0.22, t * 0.05, t * 0.78, t * 0.61), fill=(255, 255, 255, 255))
    d.polygon(
        [(t * 0.30, t * 0.48), (t * 0.70, t * 0.48), (t * 0.50, t * 0.95)],
        fill=(255, 255, 255, 255),
    )
    # furo central
    d.ellipse((t * 0.40, t * 0.23, t * 0.60, t * 0.43), fill=(0, 0, 0, 0))
    img.resize((tamanho, tamanho), Image.LANCZOS).save(pasta / "ic_tracking.png")
    print(f"drawable-{densidade}: ic_tracking {tamanho}px")

# Splash: fundo bege do app (#f3ead9) com o ícone no centro, nos tamanhos
# que o template do Capacitor já espera.
for pasta_nome, (largura, altura) in {
    "drawable": (480, 320),
    "drawable-land-mdpi": (480, 320),
    "drawable-land-hdpi": (800, 480),
    "drawable-land-xhdpi": (1280, 720),
    "drawable-land-xxhdpi": (1600, 960),
    "drawable-land-xxxhdpi": (1920, 1280),
    "drawable-port-mdpi": (320, 480),
    "drawable-port-hdpi": (480, 800),
    "drawable-port-xhdpi": (720, 1280),
    "drawable-port-xxhdpi": (960, 1600),
    "drawable-port-xxxhdpi": (1280, 1920),
}.items():
    pasta = RES / pasta_nome
    pasta.mkdir(parents=True, exist_ok=True)
    splash = Image.new("RGBA", (largura, altura), (243, 234, 217, 255))
    lado = int(min(largura, altura) * 0.42)
    desenho = ORIGEM.resize((lado, lado), Image.LANCZOS)
    desenho.putalpha(mascara_arredondada(lado))
    splash.paste(
        desenho, ((largura - lado) // 2, (altura - lado) // 2), desenho
    )
    splash.convert("RGB").save(pasta / "splash.png")
    print(f"{pasta_nome}: splash {largura}x{altura}")

print("Ícones Android gerados a partir de icons/icon-512.png")
