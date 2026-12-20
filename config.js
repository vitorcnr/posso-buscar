// Configuração do backend (Supabase) do Posso Buscar.
//
// Onde pegar estes valores: no painel do Supabase, abra seu projeto e vá em
// Settings → API. Copie:
//   - "Project URL"  → supabaseUrl
//   - "anon public"  → supabaseAnonKey
//
// A anon key é PÚBLICA por design: ela só identifica o projeto, e quem
// protege os dados são as políticas de Row Level Security (RLS) do
// supabase/schema.sql — sem login ela não lê nada, e logado cada pessoa
// só enxerga o que as políticas permitem (localização só entre mútuos).
//
// NUNCA coloque aqui a chave "service_role": ela ignora o RLS e daria
// acesso total ao banco para qualquer visitante do site.
//
// Enquanto os dois campos estiverem vazios, o app roda em MODO
// DEMONSTRAÇÃO (amigos e mensagens simulados), igual ao protótipo.
window.POSSO_BUSCAR_CONFIG = {
  supabaseUrl: "https://gtjsxxyzkmfzvmoraoxf.supabase.co",
  supabaseAnonKey: "sb_publishable_HgUmcfDpjOK70SiU6MzlMA_vrGdeoL5",
  // Chave PÚBLICA VAPID (Web Push do "pedir atualização"). É pública por
  // design, igual à anon key. A chave PRIVADA correspondente fica só como
  // segredo da Edge Function no Supabase (VAPID_PRIVATE_KEY) — nunca aqui.
  vapidPublicKey: "BMJB_wybwOA3DfCzBcnk0O_Vkv5rLrUxJ0j5wCP4Dg1FYCH5h4HJqzr500_fECWZkGY4T0BXTDprm9haI2ocwEk",
};
