# Design system do Posso Buscar 🎨

> **Paleta oficial: a da primeira versão, estilo iOS/Buscar.**
> Por preferência do Vitor (2026-12-19), o app voltou às cores da
> primeira versão — fundo cinza claro do iOS, superfícies brancas,
> azul `#0a84ff` como acento e verde `#30d158` para online/switch.
> A paleta creme/menta/coral/manteiga (“figurinha entre amigos”) foi
> aposentada; layout e funcionalidades atuais foram mantidos, só as
> cores voltaram.

A implementação vive em [`styles.css`](styles.css), organizada em
**tokens → base → componentes**. Para mudar o visual, mexa primeiro
nos tokens (`:root`); quase tudo deriva deles.

---

## Paleta

### Modo claro

| Token | Hex | Uso |
|---|---|---|
| `--bg` | `#F2F2F7` | Fundo do app (cinza claro do iOS) |
| `--surface` | `#FFFFFF` | Cards, listas, tab bar |
| `--surface-2` | `#E9E9EE` | Inputs, trilhos, bolha recebida, aba ativa |
| `--text` | `#1C1C1E` | Texto principal |
| `--muted` | `#6E6E73` | Texto secundário |
| `--border` | `#D9D9E0` | Bordas e divisores |
| `--primary` | `#0A84FF` | Azul iOS: botões, bolha “eu”, aba ativa, pin “você” |
| `--primary-strong` | `#0066CC` | Azul quando é **texto** sobre fundo claro |
| `--primary-bright` | `#409CFF` | Só decorativo (gradiente do logo/pin) |
| `--success` | `#30D158` | Verde iOS: bolinha online, switch ligado |
| `--coral` / `--coral-strong` | `#FF3B30` / `#D70015` | Vermelho iOS: perigo, badge de não lidas |
| `--bubble-me` | `#0A84FF` | Bolha enviada (texto branco) |
| `--bubble-them` | `#E9E9EE` | Bolha recebida |

### Modo escuro (`prefers-color-scheme: dark`)

Fundo preto (`#000000`), superfícies `#1C1C1E` / `#2C2C2E`, texto
`#F2F2F7`, secundário `#98989F`, borda `#38383A`, mesmo azul
`#0A84FF` (texto azul usa `#409CFF`) e mesmo verde `#30D158`.
Nenhum componente muda de forma — só os tokens trocam.

### Avatares

Cada pessoa ganha uma cor fixa da paleta de avatares (em `app.js`,
`COLORS`), com anel branco e sombra discreta. O pin “você” é azul
com anel pulsante; o pin focado ganha anel azul de destaque.

---

## Tipografia

- **Fonte:** do sistema (`-apple-system`, “SF Pro Text”, Segoe UI,
  Roboto) — zero download, cara nativa.
- **Títulos:** peso 800, `letter-spacing` levemente negativo.
- **Corpo:** 15px; secundário 13px; miúdo (badge, pills) 12px.

## Forma: raios, sombras, espaço

- **Raios estilo iOS:** cards 20px, mapa/modais 28px, balões 22px
  (cantinho de 8px do lado de quem fala), botões/inputs em pílula.
- **Sombras neutras e discretas** (preto com baixa opacidade);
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
| **Topbar** | Logo (pin azul com coração) + título da tela. Fixa, com blur. |
| **Badge da regra mútua** | Pílula branca: “🔒 Só mútuos veem localização”. **Sempre visível.** |
| **Mapa** | Grande (quase tela cheia), chips de amigos por cima, card da pessoa focada e botão de localização flutuantes. |
| **Pin de amigo** | Avatar-balãozinho colorido com anel branco. O seu é azul pulsante. |
| **Login** | Dois caminhos: “Já tenho conta” (e-mail + senha opcional, ou link/código) e “Primeira vez aqui” (link mágico). Conta lembrada neste aparelho aparece pré-preenchida. |
| **Switch de compartilhamento** | Verde iOS quando ligado, no Perfil, junto da criação de senha. |
| **Balões de chat** | Recebido: cinza `#E9E9EE`. Enviado: azul `#0A84FF`. |
| **Tab bar** | Flutuante, blur; aba ativa em azul sobre cinza. Badge vermelho. |
| **Ícone do app** | Squircle azul, pin branco com coração azul (`icons/icon.svg`). |

## Regras de uso

1. **A regra mútua aparece sempre.** Badge na topbar; pendente nunca
   aparece no mapa (no chat geral todo mundo com perfil aparece).
2. **Azul manda.** Verde só para online/switch; vermelho só para
   perigo/badge. Nada de cor decorativa competindo.
3. **Texto azul usa `--primary-strong`**, não o azul puro, para
   manter contraste.
4. **Emoji só onde é conteúdo** (figurinhas, mensagens). Ícones de
   interface são SVG em `currentColor`.

## Acessibilidade

- Contraste AA nos textos principais e secundários nos dois temas.
- Foco visível com anel azul em tudo que é interativo.
- Alvos de toque ≥ 44px; `prefers-reduced-motion` respeitado.
- Status nunca depende só de cor (texto acompanha pill/bolinha).

---

## Quer mudar o visual? Manda referência! 💌

Prints, links (Dribbble/Pinterest), cores ou “igual ao app X” —
dizendo o que te chamou atenção e onde você imagina aquilo no
Posso Buscar. Eu traduzo para os tokens daqui e atualizo este
documento junto.
