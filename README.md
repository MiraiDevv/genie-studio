# Genie Studio · 0.1.0

Prévia local de um plugin para **Hermes Desktop**. Inclui a interface do Studio e sua API REST no mesmo diretório. O painel é nativo do Desktop; não há uma página equivalente no dashboard web.

## Antes de instalar

- O pacote abre com estado vazio. Não traz um canal pré-configurado, vídeos, histórico, chaves, cookies, backups, pastas do navegador nem configuração do Hermes. A instalação `creator-studio`, se existir, é independente: nada é migrado automaticamente.
- O Hermes precisa suportar plugins unificados (`desktop/plugin.js` + `dashboard/manifest.json`). Use uma versão recente do Hermes Desktop. O pacote foi preparado em Windows; não há verificação em macOS ou Linux.
- Recursos de pesquisa pública podem chamar YouTube/Google/Trends ao serem acionados. Recursos de IA enviam o material da ação solicitada ao provedor configurado no Hermes. Nada é publicado no YouTube por este pacote.

## Revisar e instalar a cópia local

1. Extraia o ZIP. Abra `genie-studio/plugin.yaml`, `desktop/plugin.js` e `dashboard/` para revisar o código. `plugin.yaml` declara as dependências Python.
2. Copie a pasta **`genie-studio`** para **`$HERMES_HOME/plugins/`** do Hermes que você quer usar. Não substitua uma pasta `genie-studio` preexistente. Use o diretório de dados da sua instalação do Hermes, que nem sempre é `~/.hermes`.
3. Nesse Hermes, rode `hermes plugins enable genie-studio`. Aceite a instalação de dependências se o Hermes solicitar. Reinicie o backend e reabra o Desktop. Ative a interface em **Capabilities → Plugins** se ela aparecer desativada.
4. No painel, a pasta de projetos para leitura é uma escolha explícita. Se você não conectar uma pasta e não houver sincronização no perfil, a base começa vazia. Uma pasta de código do plugin não é uma pasta de projetos.

Para distribuir futuramente por Git, coloque **somente** o conteúdo revisado deste diretório na raiz de um repositório próprio. Por exemplo: `hermes plugins install SEU_USUARIO/genie-studio --enable`. O ZIP não é um argumento do comando `install`. Um repositório personalizado não é revisado pelo Marketplace.

## Dados, chave e sincronização

- O backend usa `plugin-data/genie-studio/workspace` no perfil ativo do Hermes. O histórico da pesquisa fica em `plugin-data/genie-studio/niche-research`, e os novos relatórios saem de `workspace/pesquisas` (ou uma subpasta). Não compartilhe essas pastas de execução.
- A chave de API do YouTube é opcional. Salve a sua no painel Pesquisa de nicho; o formulário não retorna o valor salvo. O Hermes guarda a chave do plugin como `GENIE_STUDIO_YOUTUBE_API_KEY` no `.env` do perfil. Não coloque a chave em arquivo do pacote, commit ou conversa.
- A sincronização com login só fica disponível se o mesmo Python do backend tiver Playwright e Chromium instalado (`python -m playwright install chromium`) e você definir `GENIE_STUDIO_ENABLE_SYNC=1` no `.env` do perfil. Na primeira execução, faça login numa janela visível do navegador dedicado; não importe a sessão de outro navegador. Ela começa selecionando apenas vídeos públicos. A opção de incluir vídeos não públicos precisa ser marcada a cada execução.
- O Gap Content clássico usa análise sem IA nesta distribuição; a rotina privada de Dreaming também foi removida. O Laboratório Editorial e as outras ferramentas de IA continuam a usar o provedor do Hermes quando você aciona uma análise.
- Os componentes locais foram testados com dados fictícios. Login do YouTube, consultas ao YouTube/Trends e chamadas ao provedor de IA não foram testados ao vivo. Veja [dependências e limites dos workers](dashboard/workers/README.md).
- Para não receber mais as rotas do estúdio, desative-o com `hermes plugins disable genie-studio`. A pasta de dados do perfil é separada da instalação; guarde ou remova seus dados de propósito, não como efeito de desinstalar.

## Referência

[SDK do Hermes Desktop](https://hermes-agent.nousresearch.com/docs/developer-guide/desktop-plugin-sdk) · [Plugins do Hermes Agent](https://hermes-agent.nousresearch.com/docs/user-guide/features/plugins)

Esta é uma cópia para revisão local, não uma publicação ou concessão de licença para redistribuir. Antes de publicar, confirme a licença do código e de quaisquer ativos incluídos.
