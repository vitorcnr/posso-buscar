# Posso Buscar — como ligar o backend (Supabase gratuito)

Este é o passo a passo para sair do modo demonstração e testar **localização
real + chat básico** com amigos. O app continua sendo um PWA estático no
GitHub Pages; o Supabase cuida de contas, banco de dados, tempo real e das
regras de privacidade (RLS).

Tempo estimado: ~10 minutos. Custo: R$ 0 no plano gratuito.

---

## 1. Criar o projeto no Supabase

1. Acesse <https://supabase.com> e crie uma conta (pode entrar com o GitHub).
2. Clique em **New project**.
3. Nome: `posso-buscar` (ou o que preferir).
4. **Database password**: gere uma senha forte e guarde num lugar seguro
   (você não vai precisar dela no dia a dia, mas ela é a chave do banco).
5. **Region**: escolha **South America (São Paulo)** se estiver disponível
   — fica mais rápido para quem está no Brasil.
6. Plano: **Free**. Clique em **Create new project** e espere provisionar
   (leva 1–2 minutos).

## 2. Criar as tabelas e as regras de privacidade

1. No painel do projeto, abra **SQL Editor** (menu lateral).
2. Clique em **New query**.
3. Abra o arquivo [`supabase/schema.sql`](supabase/schema.sql) deste
   repositório, copie **o conteúdo inteiro** e cole no editor.
4. Clique em **Run**.
5. Deve aparecer “Success. No rows returned”. Se der erro, copie a mensagem
   e revise — o script pode ser rodado de novo sem duplicar nada.

Isso cria: `profiles`, `friendships`, `locations` (só a última posição,
sem histórico), `circles`, `circle_members`, `messages`, `contact_emojis`,
as políticas de Row Level Security (localização só entre amigos mútuos com
compartilhamento ligado), as funções de convite e o Realtime.

> **Banco já existia antes?** Rode as migrations que faltarem, em ordem,
> no SQL Editor: [`supabase/migration-002.sql`](supabase/migration-002.sql)
> (emojis dos contatos) e
> [`supabase/migration-003.sql`](supabase/migration-003.sql) (chat geral
> único: move todo o histórico para uma conversa só, coloca todos os
> perfis dentro e apaga os círculos antigos). São idempotentes — pode
> rodar de novo sem duplicar nada. Rode a migration-003 **antes ou junto**
> do deploy do cliente novo. Para foto de perfil, rode também a
> [`supabase/migration-005.sql`](supabase/migration-005.sql) (coluna
> `profiles.avatar_url` + bucket público `avatars` no Storage, leitura
> pública e escrita só do dono na própria pasta). Para o Perfil saber
> em qualquer aparelho que a pessoa já criou a senha obrigatória do primeiro acesso, rode
> também a [`supabase/migration-006.sql`](supabase/migration-006.sql)
> (coluna booleana `profiles.has_password`; a senha em si continua só
> no Supabase Auth, com hash).

## 3. Configurar o login por link mágico

1. No painel, abra **Authentication → URL Configuration**.
2. **Site URL**: `https://vitorcnr.github.io/posso-buscar/`
3. Em **Redirect URLs**, adicione a mesma URL:
   `https://vitorcnr.github.io/posso-buscar/`
   - Para testar localmente também, adicione `http://localhost:8000/`
     (e/ou a porta que você usar).
4. Salve. O provedor **Email** já vem ativado por padrão — é ele que manda
   o link mágico. Não precisa mexer em senha nem em SMTP para testar.

> ⚠️ Sem esse passo, o link do e-mail redireciona para o lugar errado e o
> login “não volta” para o app.

## 4. Preencher o `config.js`

1. No painel, abra **Settings → API**.
2. Copie **Project URL** e a chave **anon public**.
3. Cole no arquivo [`config.js`](config.js):

   ```js
   window.POSSO_BUSCAR_CONFIG = {
     supabaseUrl: "https://SEU-PROJETO.supabase.co",
     supabaseAnonKey: "eyJhbGciOi...",
   };
   ```

4. Commite e publique (branch + PR, como sempre). Em alguns minutos o
   GitHub Pages atualiza e o banner “modo demonstração” some.

A **anon key é pública por design** — pode ficar no repositório público.
Quem protege os dados é o RLS: sem login ela não lê nada, e logado cada
pessoa só enxerga o que as políticas permitem. **Nunca** coloque a chave
`service_role` no `config.js`: ela ignora o RLS.

## 5. Testar com amigos

1. Abra o app publicado, entre com seu e-mail (link mágico), escolha seu
   nome. Seu perfil é criado e você já entra no **chat geral**.
2. Na aba **Perfil**, toque em **Copiar link de convite** e mande para os
   amigos (WhatsApp serve).
3. Cada amigo abre o link, entra com o e-mail dele, escolhe o nome — já
   entra no **chat geral** (como todo mundo com perfil) e cai como seu
   **amigo mútuo**.
   - Alternativa: trocar códigos (`nome#1234`) na aba Pessoas e aceitar o
     pedido. O chat não depende disso: sem amizade nenhuma, a pessoa já
     conversa no chat geral; a amizade só libera a localização.
4. Para verem a localização um do outro, **os dois** precisam ligar
   **“Compartilhar minha localização”** na aba Perfil e permitir a
   geolocalização no navegador. Estar no chat **não** liga a localização:
   são consentimentos separados.
5. Testem: andar um pouco com o app aberto e ver o pin se mover; pausar e
   ver o pin sumir; mandar mensagem no chat e ver chegar na hora.

## 6. Notificações: “pedir atualização” (Web Push, grátis)

Com o app fechado, a posição congela na última conhecida. O botão
**“Pedir atualização”** (na lista de pessoas e no card do mapa, só para
amigo mútuo com compartilhamento ligado) manda uma notificação para a
pessoa; ela toca, o app abre e a localização atualiza na hora. A
notificação **não carrega coordenadas** — só o pedido.

Para ligar isso no banco que já existe:

1. Rode `supabase/migration-004.sql` no SQL Editor (cria
   `push_subscriptions` com RLS só do dono e `push_requests` para o
   limite anti-spam). Instalação nova: o `schema.sql` já inclui.
2. No painel do Supabase, vá em **Edge Functions → Deploy a new
   function**, nome **`pedir-atualizacao`**, e cole o conteúdo inteiro
   de `supabase/functions/pedir-atualizacao/index.ts`. Mantenha
   **Verify JWT ligado**.
3. Em **Edge Functions → Secrets**, cadastre:
   - `VAPID_PUBLIC_KEY` — a mesma chave pública que está no `config.js`
     (`vapidPublicKey`);
   - `VAPID_PRIVATE_KEY` — a chave privada do par (fica **só** aí;
     nunca no repositório, nunca no `config.js`);
   - `VAPID_SUBJECT` — ex.: `mailto:seu-email@exemplo.com`.
   (`SUPABASE_URL` e `SUPABASE_SERVICE_ROLE_KEY` já são injetados.)
4. Cada pessoa ativa no próprio aparelho: **Perfil → Notificações →
   Ativar notificações**. No **iPhone**, só funciona com o app
   **adicionado à tela inicial e aberto pelo ícone** (iOS 16.4+);
   numa aba do Safari a notificação não chega. No Android pelo
   navegador/PWA também funciona; no APK Android nem precisa, porque
   lá a localização fica sempre ligada (veja `ANDROID.md`).

Limites embutidos: 1 pedido por par a cada 2 minutos (cliente e
servidor), teto de 30 pedidos/hora por pessoa, e a função só envia se
os dois forem amigos mútuos e o alvo estiver compartilhando.

## Limitações que você precisa saber

- **PWA no iOS só atualiza localização com o app aberto** (e em primeiro
  plano). Fechou/trocou de app, a posição congela na última enviada —
  os amigos veem “visto há X” e podem **pedir atualização** por
  notificação (passo 6). Localização contínua em segundo plano, igual
  ao Buscar nativo, só no **APK Android** (grátis, `ANDROID.md`); no
  iPhone isso exigiria conta paga da Apple, fora do plano.
- **E-mails do plano gratuito têm limite** (o Supabase usa um serviço de
  e-mail compartilhado com cota baixa por hora). Para um teste com poucos
  amigos está ótimo; se muita gente for entrar, configure um SMTP próprio
  em **Authentication → Emails**.
- **Projeto gratuito pausa após ~1 semana sem uso.** Se o app “parar de
  responder” depois de dias parado, abra o painel do Supabase e clique em
  **Restore project**. Os dados não são apagados.
- **Figurinhas ainda não sincronizam**: a gaveta continua local (só você vê
  as que enviar). Importar/sincronizar figurinhas é a próxima fase.
- **Notificação só para “pedir atualização”**: mensagem nova do chat
  ainda só aparece com o app aberto (com badge na aba Chat).

## Checklist de privacidade

- [x] Compartilhar localização nasce **desligado**; ligar é uma escolha
      explícita, separada de entrar no chat.
- [x] Localização só é legível entre **amigos mútuos** e com o
      compartilhamento do dono ligado — regra imposta no servidor (RLS),
      não só escondida na tela.
- [x] Só a **última posição** é guardada. Não existe histórico de onde a
      pessoa esteve.
- [x] **Pausar/desligar apaga** a posição do servidor na hora.
- [x] **Precisão aproximada** arredonda as coordenadas (~1 km) no aparelho,
      antes de enviar.
- [x] **Remover amigo** apaga a amizade e corta o acesso à localização
      imediatamente, nos dois sentidos.
- [x] O chat é geral para todo mundo com perfil (decisão de uso pessoal);
      a localização continua só entre amigos mútuos.
- [ ] Lembre seus amigos: quem tem seu link de convite, faz login e cria
      perfil vira seu amigo mútuo (e pode ver sua localização se você
      ligar o compartilhamento). Trate o link como uma chave — mande só
      para quem você quer como mútuo.

## Problemas comuns

| Sintoma | Causa provável |
|---|---|
| Banner “modo demonstração” continua | `config.js` vazio, com erro de digitação, ou Pages ainda não atualizou (espera 2 min e recarrega) |
| Link do e-mail abre página errada / não loga | Site URL / Redirect URLs não configuradas (passo 3) |
| “Link enviado” mas e-mail não chega | Spam, ou limite de e-mails do plano gratuito — espera uma hora ou configura SMTP |
| Amigo está no chat mas não vejo no mapa | Falta amizade mútua entre vocês, ou ele ainda não ligou “Compartilhar minha localização” / não permitiu geolocalização |
| Pin congelado em “visto há X” | App fechado/em segundo plano no iPhone (limitação do PWA) — use “Pedir atualização” |
| “Pedir atualização” diz que a pessoa não ativou notificações | Ela precisa ativar em Perfil → Notificações, no iPhone com o app na tela inicial e aberto pelo ícone |
| Pedido de atualização dá erro para todo mundo | Migration-004 não rodada, função `pedir-atualizacao` não publicada ou segredos VAPID faltando (passo 6) |
| Tudo parou depois de dias sem usar | Projeto gratuito pausado — restaure no painel do Supabase |
