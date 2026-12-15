# Contatos

O ViperConnect possui quatro operações diferentes para contatos:

- `GET /{phone}/contacts` lista o cache isolado da sessão, com paginação e pesquisa;
- `POST /{phone}/contacts` verifica se números ou usernames existem no WhatsApp;
- `POST /{phone}/contacts/import` adiciona ou atualiza um contato na agenda sincronizada do WhatsApp.
- `POST /{phone}/contacts/recover-crypto` reconstrói manualmente a sessão criptográfica do LID de um contato conhecido.

## Replicação segura v1 (ViperERP)

Contrato aditivo incluído na versão 4.0.45; exige aplicar a imagem no ambiente.
Publicação não comprova implantação nem homologação no ViperERP. As rotas antigas não
mudam. Com token normal no header `Authorization` e acesso à sessão, consulte
`GET /{phone}/contacts/capabilities`: `read`/`delta` descrevem as rotas novas,
não a listagem antiga. Somente Zapo + SQLite oferece esse contrato; Redis
retorna capability false/501, sem SCAN como delta. Não abre conexão WhatsApp
nem usa fallback de outro motor. Capacidade não comprova disponibilidade do worker.

`GET /{phone}/contacts/changes?limit=100` devolve
`{schema_version:1,session_id,contacts,next_cursor,has_more}`. Sem cursor,
percorre snapshot fixo por LID; depois segue journal por sequência de commit.
Limite 1–200 (padrão 100), sem OFFSET/SCAN/COUNT integral por página. Salve a
página localmente antes do cursor; continue com `next_cursor` mesmo quando
`has_more=false`. Replays são ao menos uma vez e exigem consumidor idempotente;
um checkpoint de polling pode incluir novas gravações. Triggers e contato
gravam na mesma transação: timestamps iguais/atrasados e rollback são cobertos.
Há hidratação O(agenda) uma vez por geração, em tabelas auxiliares; nenhum
contato nativo é alterado. RPC executa no worker dono, prazo 15s sem retry;
o web não abre o arquivo remoto e Redis não recebe cópia da agenda/journal.

Cada item contém `user_id` LID, `version` opaca, `deleted` e `last_updated_ms`
(não é cursor). `provider_phone_number` mantém os dígitos exatos da Zapo;
`phone_number` mantém a apresentação brasileira. Não transformar LID em PN,
alterar PN do provider por heurística nem usar username como identidade.
Nomes/username vêm só do contact store, sem rede/alias não journalizado.
`GET /{phone}/contacts/{user_id}` lê o LID exato com a mesma versão.
Remoção física/clear/prune gera tombstone e 404 individual; TTL lógico não
gera evento. **Remoção de cache não comprova exclusão remota. O ERP não deve
apagar por ausência nem tombstone.** A observação pode persistir após TTL.

Cursor assinado é vinculado a sessão/storage/owner/geração; vence em 24h por
rodada. Restore/migração/troca de owner suportados invalidam o anterior.
410 `contact_sync_generation_changed`/`contact_sync_cursor_expired` exige nova
carga, sem apagar registros ERP. Versões substituídas ficam ao menos 7 dias;
coleta oportunista limitada a 1.000/leitura preserva âncoras e tombstones.
Sem polling, não há nova limpeza agendada; retenção não é teto de disco.
Cópia manual concorrente de arquivos não é restore suportado.

`PATCH /{phone}/contacts/{user_id}` valida
`{expected_version,full_name?,phone_number?}` e retorna **501
contact_sync_outbound_not_supported**, sem comparar/executar CAS remoto,
importar, enviar à Zapo ou agendar retry. O SDK `chat.set(Contact)` instalado
não oferece CAS distribuído: `outbound=false`, `outbound_cas=false`.
Uma versão de cache não autoriza sobrescrever a agenda ou repetir resultado incerto.

Erros nunca viram agenda vazia: 400 entrada inválida; 401/403 autenticação/
escopo; 404 contato ausente; 409 provider/owner/geração/estado incompatível;
410 cursor vencido/geração alterada; 501 capability ausente; 503 worker/schema/
dado indisponível ou resposta inválida. Não avançar cursor em erro.
Contrato completo e testes: `docs/vipererp-contacts-sync-contract.md`.
Validação sintética com SDK/SQLite/HTTP/reabertura/restore não substitui
homologação do consumidor ERP nem deploy.

### Contagem do cache e progresso no ERP

`GET /{phone}/contacts` mantém `total_count` dos contatos LID canônicos da
sessão, `raw_total_count` dos registros brutos e `ignored_count` dos aliases/
registros não canônicos ignorados. O total não é o tamanho da página nem a
soma entre sessões. O painel consulta uma página mínima para exibir o total;
falha deixa a contagem desconhecida, não zero.

Esse total descreve o cache observado, não uma garantia de agenda completa no
aparelho. O ViperERP deve usar o snapshot/delta de `contacts/changes`, confirmar
seu checkpoint após persistir a página e controlar o progresso por esse fluxo.
Não somar tombstones ao total de contatos ativos nem usar a contagem do GET
antigo como cursor, garantia de sincronização concluída ou autorização para apagar.

## Recuperar criptografia de um contato

No painel, abra a sessão, entre em **Contatos** e use o ícone de atualização
do contato afetado, identificado por **Recuperar criptografia** no tooltip e
no leitor de tela. O texto não ocupa a linha dos ícones. Leia e confirme o aviso. Use esta manutenção
somente ao investigar uma falha de criptografia, como “Aguardando mensagem”.
Um contato offline ou uma mensagem ainda sem recibo não comprovam esse problema.

Uma falha de comunicação com o worker ao listar contatos retorna HTTP 503 com
código estável (`contact_directory_unavailable` ou `session_storage_worker_unavailable`),
sem derrubar o processo web. Consultas SQLite leves têm prazo de 15s; consultas
vencidas na fila não são executadas. Isso não cancela uma escrita já aceita nem
autoriza recuperar criptografia ou reenviar mensagens automaticamente.

```bash
curl -X POST "https://seu-dominio/5500000000001/contacts/recover-crypto" \
  -H "Authorization: Bearer SEU_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"user_id":"000000000000002@lid","confirm":true}'
```

```json
{
  "success": true,
  "user_id": "000000000000002@lid",
  "resent": false,
  "cooldown_seconds": 300
}
```

- Requer autenticação normal da API: token global, token da sessão ou credencial
  Manager com acesso à sessão. Não use tokens do serviço VoIP.
- Disponível somente em sessão Zapo já conectada e para LID presente no seu
  cache de contatos. Informe o `user_id` exato de `GET /{phone}/contacts`, sem
  substituir por telefone, username, grupo ou identificador de dispositivo.
- Executa no worker responsável pela sessão, usando
  `message.syncSignalSession(user_id, { force: true })` do Zapo 1.11.0. Remove a
  sessão Signal desse endereço e busca uma nova, preservando a identidade.
  Não solicita mudança de identidade nem atualiza a lista de dispositivos.
- Não limpa a conta inteira, não faz logout, não abre novo pareamento e não
  reenvia mensagens antigas. Outros contatos e o plugin VoIP não são alterados.
  A operação não é transacional: se falhar após remover a sessão antiga, ela pode
  ficar pendente de reconstrução. Não há rollback automático.
- Uma reserva atômica no Redis limita a uma tentativa por sessão/LID a cada
  cinco minutos, inclusive em falha. Não há retry automático desta operação.
- `success=true` confirma a conclusão da chamada ao SDK, não a entrega das
  mensagens nem a recuperação do conteúdo antigo. Valide um próximo envio
  deliberadamente; falhas de outros dispositivos podem exigir investigação.

Erros: `400` para LID ou confirmação inválidos; `401/403` para autenticação ou
escopo; `404 contact_not_found` para contato desconhecido; `409` para provider
incompatível ou sessão desconectada; `429 contact_crypto_recovery_cooldown`
com `Retry-After: 300`; `502` para falha ou resultado não confirmado, incluindo
timeout RPC. Um timeout não prova que a operação foi cancelada: não repita
imediatamente. Logs `ZAPO_CONTACT_CRYPTO_RECOVERY_STARTED`, `_COMPLETED` e
`_FAILED` registram sessão e LID, sem chaves ou conteúdo de mensagens.

## Adicionar à agenda do WhatsApp

```bash
curl -X POST "https://seu-dominio/5500000000001/contacts/import" \
  -H "Authorization: SEU_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "phone_number": "5500000000002",
    "full_name": "Contato Exemplo",
    "first_name": "Contato"
  }'
```

Quando a aplicação já conhece o LID, envie também `user_id`:

```json
{
  "phone_number": "5500000000002",
  "user_id": "000000000000002@lid",
  "full_name": "Contato Exemplo",
  "first_name": "Contato",
  "username": "contato_exemplo"
}
```

Resposta:

```json
{
  "success": true,
  "contact": {
    "phone_number": "5500000000002",
    "full_name": "Contato Exemplo",
    "first_name": "Contato",
    "user_id": "000000000000002@lid",
    "username": "contato_exemplo"
  }
}
```

O `phone_number` da resposta pode ser diferente do número de apresentação
enviado. Quando há LID, o ViperConnect recupera e usa o PN exato armazenado pela
Zapo, sem inserir ou remover o nono dígito no envelope do provider.

Sem `user_id`, a sessão consulta o WhatsApp para resolver o LID antes da
mutação. Se a identidade não puder ser resolvida, a API retorna erro explícito e
não fabrica um mapeamento.

### Mensagens de erro no painel e na API

O painel exibe a explicação pública retornada pela API, em português por padrão
ou inglês conforme `UNOAPI_API_LANGUAGE`. O status HTTP e o `error_code` simbólico
continuam preservados; integrações devem usar esses campos, não comparar o texto.
Não há nova permissão ou configuração: a autenticação e o isolamento da sessão
continuam os mesmos. Exemplos de erros do cadastro:

- `400`: explica qual campo está inválido (telefone, nome, LID ou username).
- `404 zapo_contact_phone_not_found`: não foi possível resolver a identidade
  WhatsApp antes de salvar. Confira DDI, DDD e número. O contato não foi salvo;
  isso **não comprova que o número não usa WhatsApp**.
- `409 zapo_client_not_connected` ou `zapo_session_owned_by_another_worker`:
  confira a conexão e o worker responsável, em vez de repetir o cadastro.
- `501 contact_book_not_configured`: cadastro na agenda indisponível na instância.
- `503 zapo_contact_lookup_unavailable`: consulta temporariamente indisponível,
  não um resultado negativo sobre o destinatário.

Exemplo HTTP 404, sem dados reais:

```json
{
  "error": "Não foi possível localizar o identificador WhatsApp deste contato. Confira o número com DDI e DDD. O contato não foi salvo; isso não confirma que o número não usa WhatsApp.",
  "error_code": "zapo_contact_phone_not_found"
}
```

Listagem, pesquisa e recuperação de criptografia também explicam os erros
conhecidos, incluindo confirmação ausente e espera de cinco minutos. Falha ou
timeout de recuperação não prova cancelamento nem desfaz uma alteração já feita.
Erros internos desconhecidos permanecem genéricos, sem exibir stack, URLs privadas
ou credenciais. O painel não tenta cadastrar, reenviar ou recuperar criptografia
automaticamente. Resultado de salvamento não confirmado exige atualizar a agenda
antes de repetir. A melhoria de mensagem não corrige por si só falhas do provider.

## Listar contatos da sessão

```bash
curl "https://seu-dominio/5500000000001/contacts?limit=20&cursor=0&search=exemplo" \
  -H "Authorization: SEU_TOKEN"
```

Use `next_cursor` na página seguinte enquanto `has_more` for `true`. O diretório
é isolado por sessão e pode ser pesquisado por nome, telefone, username ou LID.

Veja todos os campos, respostas e exemplos na [referência interativa](/api-reference).

## Identidades PN/LID e nomes de participantes

`GET /v15.0/{phone}/jidmap/{contact}` consulta o mapeamento de telefone/LID.
A listagem `GET /v15.0/{phone}/jidmap` depende de `JIDMAP_LIST_ENABLED`; o escopo
padrão é `session`, e `scope=global` consulta os registros compartilhados
legados. Ambos mantêm a autenticação e o escopo da sessão da rota.

Em sessão SQLite, os registros locais são consultados no worker dono; o
processo HTTP não abre seu arquivo. Uma chave realmente ausente é um cache
miss. Falha de SQLite/RPC, troca de geração ou migração em andamento retorna
erro explícito (`409` para conflito; `503` para indisponibilidade), não uma
listagem `200` silenciosamente incompleta nem fallback para Redis antigo.
Diagnósticos internos não são incluídos na resposta.

Quando as rotas de gerenciamento de grupos estiverem habilitadas,
`GET /v15.0/{phone}/groups/{groupId}/join_requests` resolve nomes por aliases
PN/LID somente no cache. A busca visita no máximo quatro identidades distintas
e interrompe ciclos, inclusive PN → LID → PN. Sem nome conhecido, usa username,
telefone ou LID já disponíveis; não inventa identidade nem consulta o WhatsApp
apenas para obter o nome. Isso não altera permissões, aprovação de participantes
ou o contrato de endereçamento dos grupos.
