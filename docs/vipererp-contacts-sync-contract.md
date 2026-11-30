# ViperERP ↔ ViperConnect: contrato aditivo de contatos v1

Estado: implementação e validação locais concluídas em 27/11/2026, incluídas
na release 4.0.46. Publicar código/imagem não implica aplicação em produção
nem homologação do consumidor ERP; o operador precisa atualizar a instância.
Este arquivo é o artefato compartilhado de coordenação. Não altera o ViperERP.

## Decisões de segurança

A contagem do GET antigo (`total_count`, `raw_total_count`, `ignored_count`)
descreve o cache canônico/bruto da sessão, não o tamanho da página ou uma
agenda completa comprovada do aparelho. No delta v1, o progresso é definido
pelo cursor/checkpoint confirmado, não por essa contagem; tombstones não são
novos contatos ativos nem autorização para apagar dados no ERP.

- Rotas antigas de listagem/verificação/importação permanecem inalteradas.
- A v1 de replicação confiável é **Zapo + SQLite**, no worker dono. Redis não
  oferece este delta: capabilities retorna `read=false`, `delta=false` e as
  consultas novas falham explicitamente, sem SCAN/COUNT integral por página.
- Outbound/CAS remoto **não suportado**: PATCH não chama importação nem Zapo.
  A API de agenda instalada não fornece CAS distribuído ou uma forma segura
  de conciliar mutação ambígua. Não anunciar `outbound_cas=true`.
- Autorização é o middleware existente por token e sessão; nenhum fallback
  Baileys. Nenhum socket WhatsApp é aberto pelas leituras.

## Rotas novas

`GET /{phone}/contacts/capabilities` informa `schema_version=1`, provider,
storage, `read`, `delta`, `outbound_cas=false`, `outbound=false` e motivo.

`GET /{phone}/contacts/changes?cursor=<opaco>&limit=100` (1–200):

```json
{
  "schema_version": 1,
  "session_id": "<identidade opaca da geração da agenda>",
  "contacts": [{
    "user_id": "000000000000002@lid",
    "phone_number": "5511999990000",
    "provider_phone_number": "551199990000",
    "display_name": "Contato Exemplo",
    "last_updated_ms": 1700000000000,
    "version": "<versão opaca da observação>",
    "deleted": false
  }],
  "next_cursor": "<cursor opaco inclusive quando não há mais páginas>",
  "has_more": false
}
```

`push_name` e `username` são opcionais, nativos do contact store; não se
enriquece por rede nem por alias temporal não journalizado. Username não é
identidade. `user_id` é a chave LID canônica, nunca telefone fabricado.
`provider_phone_number` preserva os dígitos exatos do provider; `phone_number`
mantém a regra brasileira de apresentação já existente. O ERP deve persistir
ambos sem substituir o LID e não deve alterar o PN do provider por heurística.

`GET /{phone}/contacts/{user_id}` lê a observação persistida de um LID exato,
devolvendo `{schema_version,session_id,contact}` com a mesma versão.
Contato desconhecido/removido retorna 404, nunca objeto vazio de sucesso.

`PATCH /{phone}/contacts/{user_id}` reserva o contrato com
`{expected_version,full_name?,phone_number?}`. Exige versão não vazia e ao
menos um campo válido, mas retorna **501 contact_sync_outbound_not_supported**,
sem comparar/executar CAS, sem efeito nem retry. A versão é um token de observação, não uma promessa CAS
no WhatsApp. Não há `success=true` nem resultado incerto convertido em sucesso.

## Paginação, gravações concorrentes e exclusões

O primeiro acesso instala journal/índices/triggers na mesma base SQLite da
agenda. A hidratação inicial é uma única transação, sem rede, e tem custo
O(agenda) uma vez por geração. Inserts/updates/deletes posteriores alimentam
o journal na própria transação do contact store, incluindo transações externas
SDK e ferramentas de manutenção; rollback também desfaz os eventos.

O cursor inicial percorre uma visão fixa do journal por chave LID, na última
versão de cada contato até a barreira de sequência capturada. Depois, o cursor
acompanha eventos por sequência de commit local, com barreira fixa por rodada.
Não usa `last_updated_ms` como posição. Mesmo timestamp, timestamp anterior e
commit tardio entram em sequência posterior sem perder a mudança. Repetir
uma página em andamento repete a mesma janela; repetir checkpoint de polling
pode incluir gravações posteriores. O consumidor confirma sua gravação local
antes de persistir `next_cursor`. A página vazia sem erro é apenas um checkpoint
válido de uma base inicializada. Não há OFFSET/SCAN/COUNT integral por página.

Remoção física/clear/prune do contact store gera tombstone
`{user_id,version,deleted:true,last_updated_ms}`. Não comprova exclusão da
agenda no aparelho: este é um feed de **observações do armazenamento**, não
uma consulta autoritativa online à agenda WhatsApp. TTL lógico por si só não
gera evento; uma observação pode continuar no feed até remoção física. O ERP
**não apaga** contatos por ausência nem tombstone remoto.

O journal preserva a versão corrente de cada LID e versões substituídas por
pelo menos 7 dias. Coleta oportunista remove até 1.000 versões por leitura,
não a versão corrente. Sem polling não há uma nova limpeza agendada, e pode
haver backlog. Cursors têm
validade absoluta de 24h por rodada; ao terminar uma rodada o checkpoint de
polling é renovado. Leitor parado além do prazo deve refazer a carga inicial,
sem apagar registros ERP. Esta retenção limita tempo, não impõe teto absoluto
de disco: o volume depende da agenda e taxa de mudanças.

Cursor é assinado e vinculado a telefone, storageId, owner e geração. Restore,
migração ou troca de worker pelo fluxo suportado invalidam a geração anterior.
Não copiar arquivos/Redis manualmente em paralelo como se fosse restore.
Erro 410 `contact_sync_generation_changed` / `contact_sync_cursor_expired`
exige nova carga; cursor adulterado/escopo diferente retorna 400. Migração ou
restore em andamento retorna 409; indisponibilidade/corrupção retorna 503.
Falha nunca é convertida em agenda vazia nem avança cursor.

A assinatura usa segredo interno gerado automaticamente e persistido nos
metadados SQLite, sem ENV/chave fornecida pelo consumidor. Não é senha nem
criptografia de backup. Não enviar o segredo ao ERP, log ou resposta HTTP.
Uma requisição atrasada com geração inferior na mesma storageId não pode
retroceder a geração já observada pelo journal.

## Pendências / validação

Validação local realizada:

- **68 testes focados aprovados**, nas suítes `contact_changes_query`,
  `contact_sync`, `contact_sync_response`, `routes/contact_sync`,
  `integration/contact_sync_e2e`, `session_storage_rpc_deadline` e
  `session_storage_rpc_routing`.
- SDK `@zapo-js/store-sqlite` real com Node SQLite: hidratação inicial,
  snapshot fixo durante gravação concorrente, timestamps iguais/anteriores,
  commit tardio, replay, no-op, rollback, clear/delete/mudança de chave,
  tombstones e coleta limitada. Sem OFFSET/SCAN/COUNT por página; plano de
  consulta do delta usa o índice de sequência.
- HTTP com middleware Manager: sessão própria/estrangeira, credencial
  inválida, query inválida, LID exato, erros estáveis/saneados e PATCH 501.
  Resposta RPC antiga/inválida não vira sucesso nem expõe campos privados.
- Arquivo SQLite sintético: reabertura preservou session_id/versão;
  snapshot/restore sintético com geração nova invalidou o cursor e preservou
  contato/PN/username. Dono/geração antigos e leitura expirada são recusados.
- **Suíte completa: 490 suítes e 5.126 testes aprovados, zero falhas**;
  5 suítes/42 testes ignorados pelos gates existentes. Cobertura acima dos
  thresholds existentes (linhas 75,73%, branches 64,19%).
- `npm run build` concluído e grafo de runtime Zapo validado.
- OpenAPI JSON, referência do site e coleções Postman regenerados;
  `validate-docs.mjs`: 69 páginas, 181 caminhos, 229 operações aprovados.
- Fixtures temporárias próprias removidas pelos testes; nenhum contato real
  consultado/importado/alterado, nenhum serviço/container reiniciado.

Limites e próximas entregas (não anunciar como suportados):

1. **Redis delta/read v1:** não implementados; capabilities false e erro
   501. O GET antigo continua funcionando como antes, sem garantia de delta.
2. **Outbound/CAS remoto:** não suportados. O ERP deve manter outbound
   desativado; não substituir por `contacts/import` nem por lock/hash local.
   Nenhuma semântica de idempotência de escrita remota é prometida nesta v1.
3. **ViperERP:** consumidor e escolha de fonte pertencem ao outro checkout;
   nada foi alterado nele. Validar schema/capabilities, gravar página+cursor
   em transação local, ignorar exclusões para apagar e não produzir outbound
   a partir da replicação. Revalidar escopo/configuração ao receber 409;
   refazer carga inicial em 410, sem apagar registros locais.
4. **Publicação/homologação:** incorporado na release 4.0.46; aplicação pelo
   operador e homologação do consumidor ERP continuam pendentes. As evidências
   acima correspondem à entrega original de 27/11. Nenhum deploy ou restart
   acompanha a publicação da imagem. Testes sintéticos não comprovam implantação.
