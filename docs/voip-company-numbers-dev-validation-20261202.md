# Ramais por empresa — validação DEV (02/12/2026)

Implementação aditiva em `unoapi-voip-service` e painel ViperConnect. `dialNumber`
é exclusivo por empresa; `username` permanece globalmente único. O cadastro gera
o usuário técnico quando omitido. Ramais legados preservam credenciais e IDs.
As APIs administrativas e os webhooks mantêm identidades técnicas estáveis.

## Evidência

- VoIP: typecheck e build aprovados; suíte completa com concorrência 2:
  568 testes, 561 aprovados, 0 falhas, 7 opcionais não executados nessa suíte.
- Painel/API: 56 testes aprovados em três suítes.
- Duas empresas com números iguais: quatro combinações dos gateways internos,
  seleção da empresa correta, portas PCM bidirecionais, gravação e BYE; REFER
  em ambos os gateways não escolhe o ID legado de outra empresa.
- Smoke Linux isolado, SQLite em tmpfs, sem sessão WhatsApp ou volume real:
  1001/1002 em duas empresas; quatro usuários técnicos; oito registros Digest
  reais via UDP/WebSocket; oito senhas incorretas rejeitadas; duplicação local
  rejeitada e simulação de rota isolada por empresa.
- Teste opcional Linux/libwebrtc executado separadamente: PCM real não silencioso
  nos dois sentidos (5/5 frames), preservado depois do re-INVITE (11/11 novos
  frames). Nenhuma conversa real foi gravada. A repetição posterior desse teste
  foi interrompida por HTTP 500 da API do Docker Desktop, não por uma asserção
  de áudio. O primeiro teste passou.
- Documentação PT/EN e OpenAPI/Postman regenerados; validador: 69 páginas,
  181 caminhos e 229 operações. `git diff --check` aprovado nos dois repositórios.

## Runtime entregue

Imagem local `viperconnect-voip-lab:tenant-numbers-dev-20261202`, digest local
`sha256:fe6a0471065daea24cb475af6e22399f5dd3a8e07fa08d0d91de798adec5dd8a`.
O ENV externo do laboratório foi fixado nessa imagem. O contêiner VoIP usa essa
imagem, está saudável, conserva `viperconnect-mobile-lab_voip-data` e não contém
as empresas sintéticas do smoke. O hash do módulo de identidade carregado no
contêiner corresponde ao build local:
`88fa66902acc4771f05cf9e8c9aefadb6c4cc0139c20d5ef7d33c017e900ebac`.

Web saudável em `http://localhost:19876`, arquivos do painel servidos com o novo
campo. Redis, RabbitMQ, broker, worker Zapo, VoIP, Coturn e controle de serviços
foram iniciados. A compilação manual concluiu; o watcher de compilação apresentou
ENOMEM/pressão de recursos e foi encerrado, sem encerrar os serviços runtime.
A API do Docker Desktop retornou 500 transitoriamente; a conferência final pela
API compatível 1.52 funcionou. Nenhuma reinicialização do Docker/WSL foi feita.

Sem commit, push, tag, publicação ou mudança em produção. Ainda falta homologar
o cenário novo com telefones/aplicativos físicos; não confundir com os testes
sintéticos acima. A documentação funcional está em `docs-site/guide/telephony.md`
e, no repositório VoIP, `docs/company-extension-numbers.md`.

## Limpeza

O contêiner sintético e a rede temporária foram removidos. A imagem DEV e o script
`lab/voip-tenant-numbers-smoke.cjs` são entregáveis e foram preservados.

A política do ambiente bloqueou a remoção dos diretórios abaixo, apesar da
checagem de caminho, conteúdo descartável e ausência dos processos dos testes.
Não houve tentativa de contornar a restrição. Total: 20 diretórios, 51.387 bytes,
somente JSONs gerados por testes, sem sessões reais. São regeneráveis, mas
permaneceram no disco; nenhuma limpeza global foi realizada.

```text
C:\Users\caita\AppData\Local\Temp\viperconnect-voip-test-13928
C:\Users\caita\AppData\Local\Temp\viperconnect-voip-test-248116
C:\Users\caita\AppData\Local\Temp\viperconnect-voip-test-249700
C:\Users\caita\AppData\Local\Temp\viperconnect-voip-test-251468
C:\Users\caita\AppData\Local\Temp\viperconnect-voip-test-260668
C:\Users\caita\AppData\Local\Temp\viperconnect-voip-test-264020
C:\Users\caita\AppData\Local\Temp\viperconnect-voip-test-266088
C:\Users\caita\AppData\Local\Temp\viperconnect-voip-test-267472
C:\Users\caita\AppData\Local\Temp\viperconnect-voip-test-269328
C:\Users\caita\AppData\Local\Temp\viperconnect-voip-test-273052
C:\Users\caita\AppData\Local\Temp\viperconnect-voip-test-273632
C:\Users\caita\AppData\Local\Temp\viperconnect-voip-test-274060
C:\Users\caita\AppData\Local\Temp\viperconnect-voip-test-278444
C:\Users\caita\AppData\Local\Temp\viperconnect-voip-test-279792
C:\Users\caita\AppData\Local\Temp\viperconnect-voip-test-280004
C:\Users\caita\AppData\Local\Temp\viperconnect-voip-test-280428
C:\Users\caita\AppData\Local\Temp\viperconnect-voip-test-281868
C:\Users\caita\AppData\Local\Temp\viperconnect-voip-test-284812
C:\Users\caita\AppData\Local\Temp\viperconnect-voip-test-4784
C:\Users\caita\AppData\Local\Temp\viperconnect-voip-test-50204
```
