# Automation: contrato de transporte ViperConnect → ViperChat

Implementação na branch existente `mobile-primary`, incluída na release 4.0.53.
A publicação não implica deploy. Sem nova branch, mudanças no ViperChat,
ENV de produto, credencial ou container.

## Entrada e limites

`POST /{version}/{phone}/messages` aceita `automation` opcional, usando a
autenticação e o isolamento de sessão existentes, inclusive resolução do alias
de Phone Number ID. A rota de marketing herda o mesmo parser. Não habilita
envio pelo provider Meta: o runtime de mensagens continua Zapo.

```json
{
  "to": "14155550102",
  "type": "text",
  "text": { "body": "Mensagem sintética" },
  "automation": {
    "source": "vipererp",
    "type": "payment_reminder",
    "reference_id": "synthetic-123456"
  }
}
```

Objeto estrito, três strings obrigatórias: `source`/`type` de 1–64 caracteres
ASCII alfanuméricos ou `_ . : -`, começando por alfanumérico; `reference_id`
opaco de 1–128 caracteres, sem controles ou espaços nas extremidades. Não
converte referências numéricas em strings nem elimina zeros. Objeto nulo,
arrays, campos extras ou faltantes são rejeitados com `automation_invalid`
antes de upload/fila. Operações `status` rejeitam `automation_requires_message`.

`source` é uma declaração do cliente autenticado, não prova de identidade do
ERP, autorização financeira ou decisão de negócio. Nenhuma regra de cobrança,
configuração de painel, deduplicação por referência ou automação é executada aqui.

## Persistência e saída

1. O envelope AMQP inclui o bloco, inclusive em retries/atrasos e nas duas filas
   de preparação de vídeo. Não depende de memória do processo.
2. Antes do provider, o worker grava `unoapi-message-automation:{session}:{id}`
   no backend Redis ou SQLite selecionado. O namespace integra a classificação
   de dados de sessão para migração/backup; não entra nas credenciais do SDK.
3. Após aceite, a associação é estendida aos IDs reais conhecidos do provider.
   O bind é imutável e atômico por conjunto de aliases: Lua no Redis,
   transação no SQLite. Conflito não sobrescreve nenhum alias.
4. Retenção segue `DATA_TTL`, com fallback de 30 dias. Retries não prolongam
   registros existentes; aliases novos herdam a menor retenção já conhecida.
5. O bloco é removido da cópia enviada ao provider. O envelope original é
   preservado para conclusão/retry. Nenhum campo é acrescentado aos SDK options.
6. Somente o destino ViperChat/Chatwoot recebe
   `message_echoes[].automation`. Mensagens comuns, recibos, webhooks genéricos
   e Typebot não recebem a extensão. A seleção de destino já existente é mantida.
7. Recuperação com o ID público restaura o bloco persistido quando omitido;
   tentativa de substituição falha com `automation_conflict`. Reabertura do
   SQLite e replay de eco sem bloco inline recuperam a associação por ID/alias.

Persistência/lookup indisponível não é ausência confirmada: gera erro, não um
envio/eco silenciosamente desmarcado. Sucesso do provider continua protegido
pelo guard existente: falha posterior retoma conclusão, não um segundo envio.
Depois de expirado o registro, não há recuperação arbitrária de metadados que
não estejam mais no envelope. Não existe transação distribuída exactly-once.

## Caixas parceiras Meta + ViperConnect

O ID público UnoAPI e `provider_message_id` permanecem inalterados, inclusive
aliases de citação/reação. A Meta não recebe esse bloco customizado e seu echo
nativo não o devolve. O ViperChat deve mesclar os metadados do echo ViperConnect
no registro já correlacionado, mesmo se a observação Meta chegar primeiro.
Não fabricar `wamid.`, mudar IDs, deduplicar por referência ERP nem interpretar
ausência da marca como prova de envio manual.

A implementação deste transporte não altera o código do ViperChat nem comprova
que uma versão publicada dele já interpreta/mescla o campo. A interpretação é
responsabilidade do consumidor. O teste usa um receptor HTTP local sintético,
não uma caixa parceira real nem credenciais Meta.

## Validação sintética

- Parser e rotas: formatos inválidos, todos os tipos solicitados, ausência e
  ausência de efeitos de fila em rejeições.
- HTTP completo: token de sessão válido, falta de token, acesso a outra sessão,
  alias de Phone Number ID, envelope JSON, SQLite real, provider simulado sem
  `automation` e receptor HTTP exclusivamente em loopback.
- Texto, áudio, imagem, vídeo, PDF e interativos/Pix: conteúdo não alterado,
  inclusive a adaptação existente de Pix simples para eco textual.
- Retries pré-aceite, falha de eco pós-aceite, nova instância de job,
  recuperação sem bloco e rejeição de referência conflitante.
- Redis real do container DEV preexistente `viperconnect-mobile-lab-redis-1`:
  Lua de bind, aliases, isolamento, expiração, conflito sem escrita parcial e
  metadado corrompido explícito. Chaves sintéticas UUID removidas no teardown.
- SQLite real: bind, aliases, retenção, isolamento e close/reopen; diretórios
  sintéticos temporários removidos no teardown.
- Staging/transcode mantêm `automation` e o mesmo ID UnoAPI. Regressões existentes
  de provider, recibos, mídia, filas, RPC, migração e documentação são executadas
  na suíte completa, sem enviar mensagem WhatsApp real.

Testes principais: `__tests__/integration/message_automation_http.ts`,
`message_automation_redis.ts`, `__tests__/jobs/message_automation.ts`,
`__tests__/services/automation_metadata.ts` e suites existentes atualizadas.
PT/EN, OpenAPI JSON/YAML, referência pública e Postman acompanham o contrato.

Resultado inicial com Zapo 1.13: **532 suítes / 5.753 testes passaram**, seis suítes / 46
testes ignorados, zero falhas, com cobertura e limites existentes aprovados.
Os testes Redis reais acima foram habilitados com as flags de teste existentes.
TypeScript runtime e grafo Zapo-only, lint, validação de 69 páginas / 182 caminhos /
230 operações e build VitePress passaram. O build de documentação teve apenas
o aviso conhecido de tamanho de chunk. Naquele estágio não houve publicação.
Após autorização para a release 4.0.53, a repetição completa com Zapo 1.14 e
stores 1.5 passou: **533 suítes / 5.755 testes**, seis suítes / 46 testes
ignorados, zero falhas. A publicação continua separada de deploy de produção.
