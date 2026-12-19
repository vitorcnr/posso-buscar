# Design system do Posso Buscar 🎨

> **Conceito: “figurinha entre amigos”.**
> Fofo e amigável sem ser infantil — cara de app social de amigos próximos,
> com toque de figurinha de WhatsApp/Telegram. Fundo creme/menta, superfícies
> brancas bem arredondadas, sombras macias coloridas, avatares com anel branco
> grosso (efeito sticker) e acentos coral e amarelo manteiga.

A implementação vive em [`styles.css`](styles.css), organizada em
**tokens → base → componentes**. Para mudar o visual, mexa primeiro nos
tokens (`:root`); quase tudo deriva deles.

---

## Paleta

### Modo claro

| Token | Hex | Uso |
|---|---|---|
| `--bg` | `#F6FBEE` | Fundo do app (creme com toque de menta) |
| `--bg-glow-*` | `#DFF5E3` · `#FFEEC9` · `#FFE0D6` | Brilhos decorativos suaves no fundo |
| `--surface` | `#FFFFFF` | Cards, listas, balões recebidos |
| `--surface-2` | `#EAF6EF` | Inputs, trilhos, fundo de aba ativa |
| `--surface-butter` | `#FFF1D6` | Badge da regra mútua, mensagens de sistema |
| `--surface-coral` | `#FFE3DC` | Fundo pastel alternado (figurinhas) |
| `--text` | `#173B33` | Texto principal (contraste 11,7:1 no fundo) |
| `--muted` | `#4D6F64` | Texto secundário (≥ 4,9:1) |
| `--primary` | `#0B8573` | Verde-menta/teal vibrante: botões, balão “eu”, switch ligado |
| `--primary-strong` | `#076B5C` | Primária quando é **texto** sobre tinta clara |
| `--primary-bright` | `#17BEBB` | Só decorativo (gradientes, brilhos) — nunca texto |
| `--coral` | `#FF7A66` | Acento decorativo (coração do ícone, detalhes) |
| `--coral-strong` | `#B23A2A` | Coral quando é texto/badge (4,9:1) e anel de foco |
| `--butter` | `#FFD66E` | Acento decorativo (pontinho de seção, seleção de texto) |
| `--butter-ink` | `#8A5A00` | Texto sobre manteiga (5,3:1) |
| `--pink` / `--lavender` / `--sky` | `#FF9EBB` · `#B8A9E8` · `#7AC7E8` | Pastéis de apoio (cartela de figurinhas, detalhes) |
| `--success` | `#178A5B` | Bolinha “online” |

### Modo escuro (`prefers-color-scheme: dark`)

Fundo verde-petróleo profundo (`#0C2420`), superfícies elevadas
(`#14332D` / `#1B423A`), texto `#F2FBF6` (15,4:1), primária vira menta
luminosa (`#2DD4BF`) com tinta escura por cima (`#06332B`, 7,4:1) e os
mesmos acentos coral/manteiga. Nenhum componente muda de forma — só os
tokens trocam.

### Avatares

Cada pessoa ganha uma cor fixa da paleta de avatares (em `app.js`,
`COLORS`): `#D6336C`, `#7C5CD6`, `#B45F06`, `#178A5B`, `#2277B3`,
`#C93B2A`, `#96690A`, `#8A5A44`. São tons doces, mas escuros o bastante
para as iniciais brancas manterem contraste. Avatar sempre com anel
branco grosso (3,5px) + sombra de sticker, e uma leve inclinação
alternada nas listas (−3°/+3°), como figurinha colada.

---

## Tipografia

- **Fonte:** do sistema, com preferência pela arredondada do iOS
  (`ui-rounded`, “SF Pro Rounded”) — zero download, cara nativa.
- **Títulos:** peso 800, `letter-spacing` levemente negativo
  (tela 32px, card 18px, seção 15px).
- **Corpo:** 15px; secundário 13px; miúdo (badge, pills) 12px sempre
  em peso 800 para não sumir.

## Forma: raios, sombras, espaço

- **Raios grandes em tudo:** cards 26px, mapa 32px, balões 22px
  (com um cantinho de 8px do lado de quem fala), botões/inputs/pills
  totalmente redondos (`999px`).
- **Sombras macias e coloridas:** tingidas de verde
  (`rgba(18,90,76,…)`) no claro, nunca cinza puro. Botão primário tem
  sombra da própria cor (`--shadow-primary`).
- **Espaçamento** em escala de 4px (`--space-1` … `--space-6`).
- **Alvos de toque ≥ 44px** em botões, abas, segmentado e figurinhas.

## Movimento

- Micro-interações curtas (140–240ms) com um leve “pop”
  (`cubic-bezier(.34,1.4,.64,1)`): apertou, encolhe pra 96%.
- Mensagem nova entra subindo com fade; troca de tela tem fade suave;
  o pin “você” pulsa um anel menta; a aba ativa levanta o ícone.
- Tudo respeita `prefers-reduced-motion`: sem animação para quem pede.

---

## Componentes

| Componente | Como é |
|---|---|
| **Topbar** | Logo (pin com coração, levemente girado) + título da tela + “Posso Buscar · protótipo”. Fixa, com blur sobre o fundo. |
| **Badge da regra mútua** | Pílula manteiga giradinha (1,5°): “🔒 Só mútuos veem localização”. **Sempre visível, em todas as telas** — é a regra central do app. |
| **Mapa** | Moldura branca grossa (anel de sticker), raio 32px, sombra grande. |
| **Pin de amigo** | Avatar-balãozinho: círculo colorido, anel branco, rabinho embaixo. O seu pin é menta com anel pulsante. |
| **FAB “Minha localização”** | Pílula branca flutuante com ícone de mira. |
| **Card de compartilhamento** | Gradiente branco→menta, switch grande, segmentado em pílula (Precisa/Aproximada/Pausar). |
| **Lista de pessoas** | Cada pessoa é um card próprio (não uma lista grudada), avatar sticker inclinado, bolinha de online com halo. |
| **Pills de status** | “Mútuo” = menta; “Pendente · sem localização” = manteiga. Cor nunca é o único sinal: o texto diz o status. |
| **Balões de chat** | Recebido: branco com borda e sombra. Enviado: gradiente menta. Cantinho assimétrico do lado de quem fala. |
| **Mensagem de sistema** | Pílula manteiga tracejada, centralizada (ex.: “fulano entrou no chat geral”). |
| **Figurinha enviada** | Sem balão: sombra de sticker e leve giro (±2°). |
| **Gaveta de figurinhas** | Cartela com fundos pastel alternados (menta, manteiga, coral, lavanda); hover gira e cresce. |
| **Barra de escrever** | Pílula flutuante com blur, botão de figurinhas redondo manteiga. |
| **Tab bar** | Flutuante, arredondada (32px), blur; aba ativa ganha fundo menta e ícone SVG (pin, pessoas, balão) — sem emoji. Badge de não lidas em coral. |
| **Ícone do app** | Squircle em gradiente menta, pin branco com coração coral, brilhos manteiga/rosa (`icons/icon.svg`). |

## Regras de uso

1. **A regra mútua aparece sempre.** Badge na topbar em todas as telas;
   pendente nunca aparece no mapa (no chat geral todo mundo com perfil aparece), e a pill dele diz
   “sem localização” por extenso.
2. **Cor decorativa ≠ cor de texto.** `--primary-bright`, `--coral` e
   `--butter` são para enfeite; texto usa as versões `-strong`/`-ink`,
   que passam no contraste AA.
3. **Nada de cinza puro.** Sombras, bordas e fundos são tingidos de
   verde/creme para manter o clima quente.
4. **Emoji só onde é conteúdo** (figurinhas, mensagens). Ícones de
   interface são SVG em `currentColor`.
5. **Um acento por vez.** Menta manda; coral e manteiga entram em
   detalhes pequenos (badge, coração, pontinho de seção).

## Acessibilidade

- Contraste AA nos textos (valores na tabela da paleta).
- Foco visível com anel coral (claro) / manteiga (escuro) em tudo que
  é interativo, incluindo o switch.
- Alvos de toque ≥ 44px; `prefers-reduced-motion` respeitado.
- Status nunca depende só de cor (texto acompanha a pill/bolinha).

---

## Quer mudar o visual? Manda referência! 💌

O jeito mais fácil de evoluir esse design system é mostrar o que você
acha bonito. Pode mandar de qualquer um destes jeitos:

- **Prints** de apps que você gosta (a tela inteira ou um detalhe:
  “esse botão”, “esse card”, “essa tab bar”).
- **Links** — Dribbble, Behance, Pinterest, um site, um app na loja.
- **Cores** — um print de paleta, um código hex, ou só descrever
  (“mais roxinho”, “fundo mais escuro”, “menos fofo, mais clean”).
- **Figurinhas suas** — elas dizem muito sobre o clima que você quer;
  dá pra tirar a paleta delas.
- **Comparações** — “igual ao app X, mas com a cor do Y”.

Junto com a referência, se puder, diz **o que exatamente** te chamou
atenção nela (a cor? o formato? a fonte? o clima geral?) e **onde**
você imagina aquilo no Posso Buscar (mapa, chat, pessoas, tudo).
Aí eu traduzo a referência para os tokens daqui, atualizo este
documento e o visual muda de forma consistente no app inteiro —
sem quebrar contraste nem as regras acima.
