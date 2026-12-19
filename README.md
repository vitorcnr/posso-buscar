# Posso Buscar (protótipo)

Protótipo de um app inspirado no **Buscar (Find My)** do iPhone, com **chat integrado** e **figurinhas** estilo WhatsApp/Telegram. É um **PWA** (app web instalável na tela inicial), feito em HTML/CSS/JS puro, sem etapa de build — pronto para publicar no GitHub Pages.

> ⚠️ **É um protótipo:** os amigos, as localizações e as mensagens são **simulados** neste aparelho. Não há contas nem servidor ainda. A única localização real é a sua, se você tocar em “Minha localização” e autorizar.

## A ideia

- Você adiciona amigos e vê a localização deles em tempo real no mapa, como no Buscar.
- **Regra central de privacidade: a localização só é visível entre quem se adicionou mutuamente.** Se você adicionou alguém e a pessoa ainda não aceitou (ou vice-versa), nenhum dos dois vê a localização do outro.
- Ao virar amigo mútuo, a pessoa **entra automaticamente no chat do círculo**, junto com todos os seus outros amigos mútuos — sem precisar criar grupo manualmente.
- No chat dá para mandar texto e **figurinhas**, incluindo as suas: toque em 😊 → “＋ Minhas figurinhas” e envie os arquivos `.webp`, `.png` ou `.jpg` que você usa no WhatsApp/Telegram. Elas ficam salvas neste aparelho.

## O que funciona neste protótipo

- Mapa em tela cheia (Leaflet + OpenStreetMap) com pins dos amigos mútuos se movendo em tempo real (simulação), distância e “visto há X”. Se o mapa não carregar (offline), aparece um mapa de reserva com as posições aproximadas.
- Botão “Minha localização” usando a Geolocation API (só com a sua permissão).
- Aba **Pessoas**: amigos mútuos, convites pendentes (enviados e recebidos, com botão Aceitar) e adicionar amigo por nome/código — o aceite é simulado após alguns segundos, a pessoa vira mútua, aparece no mapa e entra no chat com mensagem de sistema.
- Interruptor “Compartilhar minha localização” + precisão **Precisa / Aproximada (~1 km) / Pausar**.
- Aba **Chat**: mensagens simuladas dos amigos, enviar texto, gaveta de figurinhas (exemplos embutidos + upload das suas), histórico e figurinhas salvos localmente (`localStorage`).
- Visual mobile-first estilo iOS, com abas Mapa / Pessoas / Chat e modo escuro seguindo o sistema (`prefers-color-scheme`).
- Instalável na tela inicial (manifest + service worker com cache do app para abrir offline).

## Como rodar localmente

Qualquer servidor de arquivos estáticos serve. Na pasta do projeto:

```bash
python3 -m http.server 8000
```

Depois abra <http://localhost:8000> no navegador. (Abrir o `index.html` direto pelo arquivo também mostra a interface, mas service worker e geolocalização exigem `localhost` ou HTTPS.)

Para testar no celular na mesma rede Wi-Fi, rode o servidor e acesse `http://IP-DO-COMPUTADOR:8000` — note que, sem HTTPS, o navegador do celular pode bloquear geolocalização e instalação; para isso, publique no GitHub Pages (abaixo).

## Como publicar no GitHub Pages

1. Crie um repositório no seu GitHub (ex.: `posso-buscar`) e envie o conteúdo **desta pasta** para ele:
   ```bash
   git init
   git add .
   git commit -m "Protótipo Posso Buscar (PWA)"
   git branch -M main
   git remote add origin https://github.com/vitorcnr/posso-buscar.git
   git push -u origin main
   ```
2. No GitHub, abra o repositório → **Settings → Pages**.
3. Em “Build and deployment”, escolha **Deploy from a branch**, branch `main`, pasta `/ (root)`, e salve.
4. Em alguns minutos o app fica em `https://vitorcnr.github.io/posso-buscar/` — já com HTTPS, então geolocalização, service worker e instalação funcionam.

## Como instalar na tela inicial

- **iPhone (Safari):** abra o link publicado → botão Compartilhar → **“Adicionar à Tela de Início”**.
- **Android (Chrome):** abra o link → menu ⋮ → **“Instalar app”** (ou “Adicionar à tela inicial”).

Ele abre em tela cheia, com ícone próprio, como um app comum.

## Limitações do PWA (importante)

- **Localização em segundo plano:** no iOS, um PWA só acessa a localização **com o app aberto** (e, em geral, em primeiro plano). Não dá para acompanhar amigos “o tempo todo” com o app fechado como o Buscar nativo faz. No Android a situação é um pouco melhor, mas também há restrições. Para localização contínua de verdade, a versão final provavelmente precisa ser um app nativo (ou híbrido, ex.: Capacitor/React Native) com permissão de localização em segundo plano.
- **Notificações:** push em PWA no iOS existe a partir do iOS 16.4 para apps instalados na tela inicial, mas exige servidor de push e tem limitações.
- **Figurinhas do WhatsApp/Telegram:** não há importação automática dos seus pacotes — o WhatsApp não oferece isso. O caminho é exportar/salvar os arquivos das figurinhas (`.webp`) e enviá-los pelo botão de upload; no Telegram, dá para baixar os arquivos do pacote e fazer o mesmo.
- **Dados locais:** mensagens, figurinhas e amigos adicionados ficam só neste navegador (`localStorage`, ~5 MB). Limpar os dados do site apaga tudo.

## Arquitetura proposta para a versão real

Para sair do protótipo, o caminho mais simples é um backend gerenciado com tempo real, ex.: **Supabase** (Postgres + Auth + Realtime + Storage) ou **Firebase** (Auth + Firestore + Storage). Esboço com Supabase:

**Tabelas**

| Tabela | Campos principais |
|---|---|
| `profiles` | `id` (usuário), `nome`, `codigo` (ex.: `maria#1234`), `avatar_url` |
| `friendships` | `requester_id`, `addressee_id`, `status` (`pending`/`accepted`/`blocked`), `created_at` |
| `locations` | `user_id`, `lat`, `lng`, `precisao`, `atualizado_em` (uma linha por usuário, sobrescrita) |
| `circle_messages` | `id`, `autor_id`, `tipo` (`text`/`sticker`/`system`), `conteudo`, `criado_em` |
| `stickers` | `id`, `dono_id`, `arquivo_url`, `pacote` |

**Regras de privacidade (o coração do app)** — impostas no servidor com Row Level Security (RLS), nunca só na interface:

- `locations`: um usuário só pode **ler** a localização de outro se existir uma `friendships` com `status = 'accepted'` entre os dois; só pode **escrever** a própria.
- Compartilhar é opt-in: interruptor liga/desliga, precisão aproximada arredonda as coordenadas no cliente antes de enviar, e pausar para de enviar (amigos veem “última posição há X”).
- Chat do círculo: ao aceitar uma amizade, a pessoa passa a ter acesso ao chat; mensagens antigas — decidir se quem entra vê o histórico ou só da entrada em diante (recomendado: só da entrada em diante).
- Bloquear/remover amigo revoga na hora o acesso à localização e ao chat.

**Tempo real:** o cliente envia a própria posição a cada X segundos/metros (com o app aberto, no PWA) e assina as atualizações de `locations` e `circle_messages` via Realtime/WebSocket. Para economizar bateria e dados, enviar só quando se mover > ~25 m ou a cada 30 s.

**Figurinhas:** upload para o Storage (bucket por usuário, leitura para amigos mútuos), formatos `.webp`/`.png`, limite de tamanho (ex.: 500 KB) e moderação básica. Pacotes compartilháveis por link viriam depois.

**Contas:** login por e-mail/link mágico ou telefone; o “código” (`nome#1234`) serve para adicionar sem expor e-mail/telefone.

## Estrutura do projeto

```
posso-buscar/
├── index.html            # telas: Mapa, Pessoas, Chat
├── styles.css            # visual estilo iOS + modo escuro
├── app.js                # simulação, mapa, chat, figurinhas
├── manifest.webmanifest  # instalação como PWA
├── sw.js                 # service worker (cache offline do app)
├── icons/                # icon-192.png e icon-512.png
└── README.md
```

Mapa: [Leaflet](https://leafletjs.com/) + dados © colaboradores do [OpenStreetMap](https://www.openstreetmap.org/copyright), carregados via CDN.
