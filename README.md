# Rota Inteligente

Aplicação de entregas com interface React, funções serverless da Vercel e banco Supabase. O Cloudflare não hospeda API nem banco: fica somente com o DNS/domínio público, caso você use um domínio próprio.

## Serviços

- **Supabase Postgres**: usuários, endereços, entregas, rotas e histórico.
- **Vercel Functions**: API e autenticação. Não é necessário manter um servidor ligado.
- **Cloudflare**: DNS do domínio (opcional). O domínio `*.vercel.app` já publica o site sem Cloudflare.
- **ViaCEP, Photon/OpenStreetMap e OSRM**: busca de endereços e roteamento pelas ruas. As instâncias públicas são gratuitas, mas têm limites e não oferecem SLA.
- **Leaflet/OpenStreetMap**: mapa interativo.

O cadastro individual de entrega mostra o endereço e o ponto localizado no mapa antes de salvar. Se o número não existir nos dados do mapa, a interface identifica o ponto como aproximado e pede confirmação. Ao gerar uma rota, o motorista escolhe seu ponto de partida salvo ou informa outro CEP e número; a nova rota é calculada a partir desse local. O mapa principal mostra somente o trecho até a próxima entrega, evitando sobrepor todos os trechos futuros. Depois que uma entrega é concluída, o trecho seguinte é calculado e exibido. A ordem das próximas paradas considera o menor tempo estimado pelas vias e tenta reduzir cruzamentos entre as sequências restantes. Após cada atualização GPS ou conclusão de entrega, recalcula as próximas paradas. A navegação no mapa pede autorização do GPS, mostra uma van no minimapa e atualiza posição e rota a cada 30 segundos. Use **Reavaliar rota** para recalcular manualmente a partir da posição atual.

A otimização reduz cruzamentos evitáveis entre trechos, mas não pode eliminar todos os cruzamentos do desenho da rota: vias de mão única, pontes, ruas e o próprio traçado viário podem exigir que o percurso se cruze.

**Limite de trânsito:** a instância pública do OSRM calcula percursos e tempos estimados com dados viários do OpenStreetMap, mas não fornece trânsito ao vivo, obras ou bloqueios em tempo real. Por isso, o sistema informa essa limitação e não afirma evitar congestionamentos. As APIs públicas também têm limites de uso e disponibilidade.

## Configuração do Supabase

1. Crie um projeto no Supabase.
2. No **SQL Editor**, execute todo o conteúdo de [`supabase/schema.sql`](./supabase/schema.sql).
3. Na página **Project Settings → API**, copie a Project URL e a chave `service_role` (ou `secret`).

A chave `service_role` dá acesso administrativo ao banco. Ela é usada exclusivamente na função server-side; nunca coloque-a no frontend nem numa variável `VITE_*`.

## Deploy da aplicação na Vercel

1. Importe este repositório na Vercel.
2. A configuração de build usa `npm run build` e a pasta `dist`.
3. Em **Settings → Environment Variables**, defina em Production, Preview e Development:
   - `SUPABASE_URL`: URL do projeto Supabase.
   - `SUPABASE_SERVICE_ROLE_KEY`: chave privada do Supabase.
   - `JWT_SECRET`: segredo aleatório com pelo menos 32 caracteres.
4. Faça deploy ou redeploy. A API fica no mesmo domínio em `/api/*`.

Para gerar o JWT secret localmente:

```bash
node -e "console.log(require('node:crypto').randomBytes(48).toString('base64url'))"
```

O arquivo `.env.example` contém apenas nomes e valores ilustrativos. Nunca publique valores reais de chaves ou tokens no repositório.

## Cloudflare para domínio próprio (opcional)

O endereço `seu-projeto.vercel.app` já fica público sem configuração do Cloudflare. Para usar um domínio comprado e gerenciado no Cloudflare:

1. Adicione o domínio em **Vercel → Project → Settings → Domains**.
2. Copie os registros DNS que a Vercel indicar para esse domínio.
3. Cadastre esses registros na aba DNS do Cloudflare. Use **DNS only** inicialmente; o HTTPS é provisionado pela Vercel.

Não publique funções, credenciais ou banco no Cloudflare.

## Desenvolvimento local

```bash
npm install
npm run dev
```

Antes do comando, configure as variáveis do `.env.example` num `.env.local` (não versionado). O Vercel CLI executa o frontend e as funções `/api` localmente. Para testar somente o frontend, execute `npx vite --host 0.0.0.0`.

## Endereço por CEP

A aplicação consulta o ViaCEP para obter rua, cidade e estado e procura o número no OpenStreetMap. Se esse número não constar nos dados cartográficos, marca automaticamente um ponto da rua como aproximado.

## Segurança e privacidade

- Todas as credenciais do Supabase e o `JWT_SECRET` ficam no ambiente server-side da Vercel.
- O frontend não recebe a chave `service_role`.
- O acesso a registros é filtrado por usuário na API; o esquema também ativa RLS e bloqueia o acesso direto às tabelas por `anon` e `authenticated`.
- O GPS só é solicitado após o motorista ativar o acompanhamento.
- O marcador de carro usa as coordenadas reais autorizadas pelo GPS.
