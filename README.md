# Posso Buscar (protótipo)

Protótipo de um app inspirado no **Buscar (Find My)** do iPhone, com **chat integrado** e **figurinhas** estilo WhatsApp/Telegram. É um **PWA** (app web instalável na tela inicial), feito em HTML/CSS/JS puro, sem etapa de build — pronto para publicar no GitHub Pages.

> ⚠️ **Dois modos:** sem backend configurado, o app roda em **modo demonstração** (amigos, localizações e mensagens simulados neste aparelho). Com o Supabase configurado (veja [SETUP.md](SETUP.md)), ele vira o **MVP testável com amigos**: contas por link mágico no primeiro acesso, com criação de senha obrigatória logo em seguida para voltar sem código, localização real só entre amigos mútuos e um chat geral em tempo real para todo mundo com perfil.

## A ideia

- Você adiciona amigos e vê a localização deles em tempo real no mapa, como no Buscar.
- **Regra central de privacidade: a localização só é visível entre quem se adicionou mutuamente.** Se você adicionou alguém e a pessoa ainda não aceitou (ou vice-versa), nenhum dos dois vê a localização do outro.
- O chat é **um só, geral**: todo mundo que criar perfil entra automaticamente e pode conversar, mesmo sem amizade mútua com todos (o app é de uso pessoal, só amigos do dono). Amizade mútua continua sendo o que libera a **localização**.
- No chat dá para mandar texto e **figurinhas**, incluindo as suas: toque em 😊 → “＋ Minhas figurinhas” e envie os arquivos `.webp`, `.png` ou `.jpg` que você usa no WhatsApp/Telegram. Elas ficam salvas neste aparelho.

## O que funciona no modo demonstração (sem backend)

- Mapa grande e simplificado (Leaflet + tiles claros Esri Light Gray, estilo Find My — sobre o mapa só “POSSO BUSCAR”) com pins dos amigos mútuos se movendo em tempo real (simulação); nomes, distância e frescor (“visto agora”/“há X”) ficam na lista abaixo do mapa. Se o mapa não carregar (offline), aparece um mapa de reserva com as posições aproximadas.
- Botão “Minha localização” usando a Geolocation API (só com a sua permissão).
- Aba **Pessoas**: amigos mútuos, convites pendentes (enviados e recebidos, com botão Aceitar) e adicionar amigo por nome/código — o aceite é simulado após alguns segundos, a pessoa vira mútua e aparece no mapa (no chat geral ela já estava).
- Interruptor “Compartilhar minha localização” + precisão **Precisa / Aproximada (~1 km) / Pausar**.
- Aba **Chat**: mensagens simuladas dos amigos, enviar texto, gaveta de figurinhas (exemplos embutidos + upload das suas), histórico e figurinhas salvos localmente (`localStorage`).
- Visual mobile-first em **bege + azul** (ver [DESIGN.md](DESIGN.md)), com abas Mapa / Chat / Perfil / Pessoas e modo escuro azul-marinho/bege seguindo o sistema (`prefers-color-scheme`).
- Instalável na tela inicial (manifest + service worker com cache do app para abrir offline).

## MVP testável com amigos (Supabase)

Com o backend ligado, o app ganha contas e dados de verdade, mantendo o
frontend estático no GitHub Pages:

- **Login persistente** neste aparelho; link mágico no e-mail para começar e, no primeiro acesso, a pessoa escolhe o nome, ganha um código de convite (`nome#1234`) e **cria a senha obrigatória** antes de o app liberar — é com ela que volta em outro aparelho/navegador (inclusive no app da tela inicial) sem código. No Perfil fica só a troca de senha. Depois disso, já entra no **chat geral** automaticamente.
- **Convite por link** (`?convite=nome#1234`): quem abre, entra e aceita já
  vira amigo mútuo de quem convidou (é isso que libera a localização entre
  os dois). Também dá para adicionar pelo código e aceitar/recusar pedidos.
  O chat não depende de convite nem de amizade: criou perfil, está dentro.
- **Localização real em tempo real** (Realtime) só entre amigos mútuos que
  ligarem o compartilhamento — consentimento separado de entrar no chat.
  Pausar/desligar apaga a posição do servidor; precisão aproximada arredonda
  ~1 km antes de enviar; só a última posição é guardada, sem histórico.
- **Chat geral único** com histórico e mensagens em tempo real e badge de
  não lidas. Sem seletor de conversas: é uma conversa só para todo mundo.
- **Mapa grande e limpo** abrindo na sua localização, só com “POSSO BUSCAR”
  sobre ele; a lista de pessoas fica abaixo do mapa (tocar num nome voa
  até o pin, com distância e frescor da posição), aba **Perfil** com
  compartilhamento de localização e **emoji para cada contato**.
- **Frescor honesto:** com o app fechado a posição não atualiza em segundo
  plano — fica a última conhecida, rotulada (“há 2 h”) e com pin apagado;
  ao abrir/voltar ao app, ela atualiza na hora.
- **Figurinhas continuam locais** neste MVP (não sincronizam ainda).
- A regra mútua é imposta no servidor com **Row Level Security** — veja
  [`supabase/schema.sql`](supabase/schema.sql).

Para ligar: siga o passo a passo em **[SETUP.md](SETUP.md)** (criar projeto
gratuito no Supabase, rodar o `schema.sql`, configurar as URLs de login e
preencher o `config.js`).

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

## Localização com o app fechado (100% grátis)

- **Android:** o APK do Posso Buscar (Capacitor, instalação direta sem loja) mantém a **localização sempre ligada** em segundo plano, com notificação fixa enquanto compartilha. Como baixar, instalar e conceder as permissões: [`ANDROID.md`](ANDROID.md).
- **iPhone:** sem conta paga da Apple não há app nativo distribuível, então o PWA usa **“Pedir atualização”** por notificação (Web Push): um amigo mútuo pede, a pessoa toca na notificação, o app abre e a posição atualiza na hora. Só funciona com o app **adicionado à tela inicial e aberto pelo ícone**, com notificações permitidas em **Perfil → Notificações**. Configuração do servidor: passo 6 do [`SETUP.md`](SETUP.md).
- **Limite honesto:** fechar o app à força (arrastar para cima) para o rastreamento até reabrir, nos dois sistemas. Com o compartilhamento pausado/desligado, nada é enviado e a posição é apagada do servidor.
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
- Chat geral: todo perfil lê/envia e vê o histórico recente (decisão do uso pessoal entre amigos). Se um dia o app abrir para mais gente, revisitar histórico/moderação.
- Remover amigo revoga na hora o acesso à localização (o chat geral continua para todo mundo com perfil).

**Tempo real:** o cliente envia a própria posição a cada X segundos/metros (com o app aberto, no PWA) e assina as atualizações de `locations` e `circle_messages` via Realtime/WebSocket. Para economizar bateria e dados, enviar só quando se mover > ~25 m ou a cada 30 s.

**Figurinhas:** upload para o Storage (bucket por usuário, leitura para amigos mútuos), formatos `.webp`/`.png`, limite de tamanho (ex.: 500 KB) e moderação básica. Pacotes compartilháveis por link viriam depois.

**Contas:** login por e-mail/link mágico ou telefone; o “código” (`nome#1234`) serve para adicionar sem expor e-mail/telefone.

## Estrutura do projeto

```
posso-buscar/
├── index.html            # telas: Mapa, Chat, Perfil, Pessoas, Login
├── styles.css            # design system estilo iOS/Buscar, paleta da primeira versão (DESIGN.md)
├── app.js                # modo demo + modo real (Supabase), mapa, chat
├── config.js             # URL + anon key do Supabase (vazio = modo demo)
├── supabase/schema.sql   # tabelas, RLS, RPCs de convite, Realtime
├── supabase/migration-002.sql  # emojis + mescla de círculos duplicados
├── supabase/migration-003.sql  # chat geral único para todo mundo com perfil
├── supabase/migration-004.sql  # notificações Web Push (pedir atualização)
├── supabase/migration-005.sql  # foto de perfil (bucket avatars)
├── supabase/migration-006.sql  # estado "já tem senha" no perfil (has_password)
├── supabase/functions/pedir-atualizacao/  # Edge Function do pedido (VAPID via segredos)
├── android/              # app Android (Capacitor) — APK grátis, ver ANDROID.md
├── ANDROID.md            # baixar/instalar o APK e permissões
├── SETUP.md              # passo a passo para ligar o backend
├── DESIGN.md             # design system documentado
├── manifest.webmanifest  # instalação como PWA
├── sw.js                 # service worker (cache offline + Web Push)
├── icons/                # PNGs 180/192/512 do Silvio (gerados no CI a partir do script — ver ANDROID.md)
└── README.md
```

Mapa: [Leaflet](https://leafletjs.com/) + tiles simplificados Esri World Light Gray (base + referência), Tiles © Esri — Esri, HERE, Garmin, © colaboradores do [OpenStreetMap](https://www.openstreetmap.org/copyright); se os tiles falharem, o app cai para o OpenStreetMap padrão, carregados via CDN.
