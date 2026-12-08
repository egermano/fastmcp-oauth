# fastmcp-oauth

POC: servidor **MCP remoto** em TypeScript ([fastmcp](https://github.com/punkpeye/fastmcp) `fastmcp/edge`), rodando numa **Function da Azion** e 100% protegido por **OAuth 2 / OIDC**.

- **Tools:** `hello_world` e `hello_name` (`{ name }` → `Hello, {name}!`)
- **Resource:** `mock://catalog/products` (JSON mockado)

## Como funciona

O servidor é um OAuth Resource Server: valida tokens, mas não os emite.

- **Validação:** o access token JWT do seu IdP é validado em `src/auth/` com `jose`. Confere assinatura pelo JWKS, `iss`, `aud`, `exp`, algoritmo, escopos e `azp`.
- **Tudo exige token:** `/mcp`, `/health` e qualquer outro path. Sem token a resposta é `401` com `WWW-Authenticate: Bearer resource_metadata=...`.
- **Públicos por exigência da spec:** só `/.well-known/oauth-protected-resource[/mcp]` e o preflight CORS.
- **Falha fechada:** config inválida responde `500`. IdP fora do ar responde `503`.

## Configuração

Tudo via variáveis de ambiente. Na Azion elas ficam na conta e são lidas com `Azion.env.get()`. A referência completa está em [`.env.example`](.env.example).

| Variável | |
|---|---|
| `OIDC_ISSUER` | **obrigatória**: issuer do IdP |
| `MCP_RESOURCE_URL` | recomendada: URL pública do `/mcp`, também usada como `aud` esperado |
| `OIDC_AUDIENCE`, `OIDC_REQUIRED_SCOPES`, `OIDC_ALLOWED_CLIENT_IDS`, `OIDC_JWKS_URI`, ... | opcionais |

No IdP, o token precisa sair com `aud` = `MCP_RESOURCE_URL` (ou o valor de `OIDC_AUDIENCE`). Para o cliente MCP logar sozinho, habilite Dynamic Client Registration ou pré-registre um client.

## Comandos

```bash
pnpm install
pnpm test               # 159 testes (unit + integração)
pnpm test:coverage      # thresholds: 95% stmts/lines/funcs, 90% branches
pnpm typecheck

# local, sem IdP real
pnpm mock-idp                                                               # IdP fake em :4400
OIDC_ISSUER=http://localhost:4400 MCP_RESOURCE_URL=http://localhost:3333/mcp azion dev

# deploy
azion create variables --key OIDC_ISSUER --value <issuer> --secret false   # repita para as demais
azion deploy

# smoke test com o client oficial do MCP (local ou deployado)
MCP_URL=https://<domínio>/mcp MCP_TOKEN=<access token> pnpm smoke
```

**CI:** toda PR roda `typecheck` + `test:coverage` no GitHub Actions ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)).

## Limitações

- Só access tokens **JWT**. Token opaco, como o do Google, não funciona.
- Sem proxy OAuth: o IdP precisa de DCR ou de um client pré-registrado.
- As tools não veem os claims do usuário (o `EdgeFastMCP` não repassa sessão).
- Stateless: o `GET /mcp` (SSE standalone) responde `405`.
