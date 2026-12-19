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

> **Banco já existia antes dos ajustes de uso real?** Rode também
> [`supabase/migration-002.sql`](supabase/migration-002.sql) no SQL Editor
> (emojis dos contatos + chat unificado: mescla círculos duplicados com os
> mesmos membros, juntando as mensagens divididas numa conversa só).
> É idempotente — pode rodar de novo sem duplicar nada.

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
   nome. Seu perfil e seu círculo são criados na hora.
2. Na aba **Pessoas**, toque em **Copiar link de convite** e mande para os
   amigos (WhatsApp serve).
3. Cada amigo abre o link, entra com o e-mail dele, escolhe o nome — e já
   cai como seu **amigo mútuo** e dentro do **chat do seu círculo**.
   - Alternativa: trocar códigos (`nome#1234`) na aba Pessoas e aceitar o
     pedido. Nesse fluxo, cada um entra no círculo do outro.
4. Para verem a localização um do outro, **os dois** precisam ligar
   **“Compartilhar minha localização”** na aba Mapa e permitir a
   geolocalização no navegador. Entrar no chat **não** liga a localização:
   são consentimentos separados.
5. Testem: andar um pouco com o app aberto e ver o pin se mover; pausar e
   ver o pin sumir; mandar mensagem no chat e ver chegar na hora.

## Limitações que você precisa saber

- **PWA no iOS só atualiza localização com o app aberto** (e em primeiro
  plano). Fechou/trocou de app, a posição congela na última enviada —
  os amigos veem “visto há X”. Localização contínua em segundo plano,
  igual ao Buscar nativo, exige app nativo/híbrido numa fase futura.
- **E-mails do plano gratuito têm limite** (o Supabase usa um serviço de
  e-mail compartilhado com cota baixa por hora). Para um teste com poucos
  amigos está ótimo; se muita gente for entrar, configure um SMTP próprio
  em **Authentication → Emails**.
- **Projeto gratuito pausa após ~1 semana sem uso.** Se o app “parar de
  responder” depois de dias parado, abra o painel do Supabase e clique em
  **Restore project**. Os dados não são apagados.
- **Figurinhas ainda não sincronizam**: a gaveta continua local (só você vê
  as que enviar). Importar/sincronizar figurinhas é a próxima fase.
- **Sem notificações push** neste MVP: mensagem nova só aparece com o app
  aberto (com badge na aba Chat).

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
- [x] O token do link de convite só é visível para o dono do círculo
      (membros não conseguem lê-lo nem convidar por conta própria).
- [ ] Lembre seus amigos: quem tem o link de convite e faz login entra no
      seu círculo e vira seu amigo mútuo. Trate o link como uma chave —
      mande só para quem você quer no círculo.

## Problemas comuns

| Sintoma | Causa provável |
|---|---|
| Banner “modo demonstração” continua | `config.js` vazio, com erro de digitação, ou Pages ainda não atualizou (espera 2 min e recarrega) |
| Link do e-mail abre página errada / não loga | Site URL / Redirect URLs não configuradas (passo 3) |
| “Link enviado” mas e-mail não chega | Spam, ou limite de e-mails do plano gratuito — espera uma hora ou configura SMTP |
| Amigo entrou no chat mas não vejo no mapa | Ele ainda não ligou “Compartilhar minha localização” ou não permitiu geolocalização |
| Pin congelado em “visto há X” | App fechado/em segundo plano no iPhone (limitação do PWA) |
| Tudo parou depois de dias sem usar | Projeto gratuito pausado — restaure no painel do Supabase |
