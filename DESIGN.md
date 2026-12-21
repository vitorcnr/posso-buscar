# Design system do Posso Buscar 🎨

> **Paleta oficial: bege principal, azul nas letras, mapa limpo estilo Buscar.**
> Correção do Vitor a partir do print do login (2026-12-20): o fundo
> azul-marinho do modo escuro com parágrafos pequenos em bege ficou
> “muito poluído”. Agora **bege é a cor principal** (fundo e
> superfícies claras) e **azul é a cor das letras** (títulos e texto
> em azul-marinho legível). O tema bege claro é forçado
> (`color-scheme: light`), mesmo com o sistema em modo escuro.
> Regra nova: **pouco texto na tela** — uma linha por ideia;
> explicação longa mora atrás de “Como funciona?” / “Saiba mais”.

A implementação vive em [`styles.css`](styles.css), organizada em
**tokens → base → componentes**. Para mudar o visual, mexa primeiro
nos tokens (`:root`); quase tudo deriva deles.

---

## Paleta

### Tema único (bege principal + azul nas letras)

| Token | Hex | Uso |
|---|---|---|
| `--bg` | `#F3EAD9` | Fundo do app (bege clarinho) |
| `--surface` | `#FFFAF0` | Cards, listas, tab bar (off-white bege) |
| `--surface-2` | `#EEE1C8` | Inputs, trilhos, bolha recebida (bege mais escuro) |
| `--text` | `#173F67` | Letras: títulos e texto (azul-marinho, 9,1:1 sobre o bege) |
| `--muted` | `#3D5A78` | Texto secundário (azul acinzentado, 6,0:1 sobre o bege) |
| `--border` | `#D8C8A8` | Bordas e divisores (bege mais escuro) |
| `--primary` | `#2563A8` | Azul principal: botões, bolha “eu”, aba ativa, pin “você” |
| `--primary-strong` | `#174A82` | Azul quando é **texto** sobre bege claro |
| `--primary-bright` | `#4A90C9` | Só decorativo (gradiente do logo/pin) |
| `--success` | `#2F8F5B` | Online, switch ligado |
| `--coral` / `--coral-strong` | `#C0392B` / `#9C2B1E` | Perigo, badge de não lidas |
| `--bubble-me` | `#2563A8` | Bolha enviada (texto branco) |
| `--bubble-them` | `#EEE1C8` | Bolha recebida |

### Sem modo escuro azul-marinho

Decisão consciente: o app força o tema bege claro (`color-scheme:
light`, `theme-color` bege). É a identidade que o Vitor pediu —
bege mandando, azul nas letras — e evita voltar ao visual poluído
do print. Botões principais seguem azuis com texto branco/bege.

### Avatares

Cada pessoa ganha uma cor fixa da paleta de avatares (em `app.js`,
`COLORS`) — azuis, marrons e tons terrosos harmonizados com o bege,
todos com contraste ≥ 4,5:1 para as iniciais brancas — com anel
off-white e sombra discreta. O pin “você” é azul com anel pulsante;
o pin focado ganha anel azul de destaque; **pin de posição antiga
(> 10 min) fica apagado** (opacidade + dessaturado).

---

## Mapa limpo estilo Find My

- **Sobre o mapa, só “POSSO BUSCAR”** (título discreto no topo, em
  pílula com blur) e o botão de minha localização. Sem chips, sem
  nomes de amigos poluindo a visualização; pin mostra só
  emoji/inicial, e o nome aparece no popup ao tocar.
- **Mapa simplificado:** tiles claros e minimalistas da **Esri
  World Light Gray** (base + referência, grátis e sem chave, com
  atribuição Esri/HERE/Garmin/OpenStreetMap; fallback automático
  para o OpenStreetMap padrão se os tiles falharem) e um
  leve filtro CSS (`sepia/saturate`) para harmonizar com o bege. Sem
  satélite e sem o excesso de rótulos/ruas coloridas do mapa padrão.
- **Pessoas fora do mapa:** abaixo dele, uma sheet estilo Find My com
  avatar/emoji, nome, distância, frescor (“visto agora”, “visto há
  5 min”, “visto há 2 h · última posição conhecida”) e status
  compartilhando/pausado. Tocar num nome continua voando até o pin,
  com popup e card de detalhes.

## Frescor da localização (limite do PWA)

Com o app fechado, a posição **não** atualiza em segundo plano: fica a
última posição conhecida, sempre rotulada com há quanto tempo foi
registrada, e o pin fica apagado depois de 10 minutos. Ao abrir o app
ou voltar para ele (`visibilitychange`/`focus`/`pageshow`), a minha
posição atualiza na hora se o compartilhamento estiver ligado. Os
textos da interface dizem isso sem prometer segundo plano.

## Chat cabendo na tela

A aba Chat tem **altura fixa da viewport** (`100dvh`): cabeçalho
compacto, mensagens roláveis no meio e compositor sempre visível
acima da tab bar, sem rolagem da página inteira. Bolhas proporcionadas
(máx. 78% da largura), espaçamento estilo iMessage, gaveta de
figurinhas com altura máxima própria e `dvh`/safe-area para o teclado
mobile não quebrar o layout.

## Tipografia

- **Fonte:** do sistema (`-apple-system`, “SF Pro Text”, Segoe UI,
  Roboto) — zero download, cara nativa.
- **Títulos:** peso 800, `letter-spacing` levemente negativo.
- **Corpo:** 16px; secundário 14px; miúdo (badge, pills) 12,5px. Nada de parágrafos pequenos empilhados.

## Forma: raios, sombras, espaço

- **Raios:** cards 20px, mapa/modais/sheet 28px, balões 20px
  (cantinho de 7px do lado de quem fala), botões/inputs em pílula.
- **Sombras quentes e discretas** (marrom com baixa opacidade);
  botão primário tem sombra azul suave.
- **Espaçamento** em escala de 4px (`--space-1` … `--space-6`).
- **Alvos de toque ≥ 44px** em botões, abas, segmentado e figurinhas.

## Movimento

- Micro-interações curtas (140–240ms); mensagem nova entra subindo
  com fade; troca de tela tem fade suave; o pin “você” pulsa.
- Tudo respeita `prefers-reduced-motion`.

---

## Componentes

| Componente | Como é |
|---|---|
| **Topbar** | Logo (pin azul com coração) + título da tela. Fixa, com blur bege. |
| **Badge da regra mútua** | Pílula off-white: “🔒 Só mútuos veem localização”. **Sempre visível.** |
| **Mapa** | Grande, tiles simplificados, só “POSSO BUSCAR” e botão de localização por cima. |
| **Sheet de pessoas** | Abaixo do mapa: tocar num nome voa até o pin (distância + frescor). |
| **Pin de amigo** | Avatar-balão com emoji/inicial e anel off-white; antigo = apagado. O seu é azul pulsante. |
| **Login** | Ícone + “Posso Buscar” + uma linha. Segmentado, campos grandes, botão grande e “Como funciona?” recolhido com as explicações. |
| **Switch de compartilhamento** | Verde quando ligado, no Perfil, junto da criação de senha. |
| **Balões de chat** | Recebido: bege `#EEE1C8`. Enviado: azul `#2563A8`. |
| **Tab bar** | Flutuante, blur; aba ativa em azul sobre bege. Badge vermelho. |
| **Ícone do app** | Silvio Santos em foto realista/macabra com lupa, sobre bege (arte embutida em `scripts/gerar-icones-pwa.py`; PNGs 180/192/512 gerados no CI). |

## Regras de uso

1. **A regra mútua aparece sempre.** Badge na topbar; pendente nunca
   aparece no mapa (no chat geral todo mundo com perfil aparece).
2. **Bege é a cor principal, azul é a cor das letras.** Verde só para online/switch;
   vermelho só para perigo/badge. Nada de cor decorativa competindo.
3. **Texto azul usa `--primary-strong`**, não o azul puro, para
   manter contraste.
4. **Nome de amigo não vai sobre o mapa.** Nomes moram na sheet/listas
   e no popup do pin.
5. **Pouco texto:** uma linha por ideia; explicação longa atrás de “Como funciona?”/“Saiba mais”, nunca em parágrafos pequenos na tela principal.
6. **Emoji só onde é conteúdo** (figurinhas, mensagens). Ícones de
   interface são SVG em `currentColor`.

## Acessibilidade

- Contraste AA no tema bege: letras azuis 9,1:1 sobre o fundo e
  10,4:1 sobre cards; secundário 6,0:1; branco sobre o botão azul 6,1:1.
- Foco visível com anel azul em tudo que é interativo.
- Alvos de toque ≥ 44px; `prefers-reduced-motion` respeitado.
- Status nunca depende só de cor (texto de frescor acompanha
  pill/bolinha/pin apagado).

---

## Quer mudar o visual? Manda referência! 💌

Prints, links (Dribbble/Pinterest), cores ou “igual ao app X” —
dizendo o que te chamou atenção e onde você imagina aquilo no
Posso Buscar. Eu traduzo para os tokens daqui e atualizo este
documento junto.
