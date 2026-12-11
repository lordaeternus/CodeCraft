<p align="center">
  <img src="public/assets/brand/codecraft-logo.svg" alt="CodeCraft" width="400">
</p>

<h1 align="center">CodeCraft · Guarnição</h1>

<p align="center"><strong>Um mapa de estratégia para acompanhar e comandar seus agentes do T3 Code.</strong></p>

<p align="center"><a href="README.md">English</a> · <strong>Português (Brasil)</strong></p>

Cada projeto vira um prédio. Cada conversa vira um herói. Pelo mapa, você vê quem está trabalhando, quem terminou e quem precisa da sua atenção. Abra uma conversa, responda ao agente ou crie uma missão sem sair do CodeCraft.

O CodeCraft roda no seu computador. Ele é uma interface complementar: **o T3 Code continua sendo o servidor que executa os agentes**. A interface do app está em português do Brasil.

<p align="center">
  <img src="docs/screenshots/map.png" alt="Mapa de estratégia do CodeCraft em modo demonstração" width="100%">
</p>

- [Instalar](#instalação-no-windows)
- [Experimentar a demonstração](#demonstração-sem-t3-code)
- [Rodar sem a janela do T3 Code](#usar-sem-abrir-a-janela-do-t3-code)
- [Desenvolvimento](#desenvolvimento)

## O que você pode fazer

| Recurso | Para que serve |
| --- | --- |
| **Mapa e Quadro** | Veja os projetos como prédios e as missões por situação. No mapa, `!` indica uma pendência, fogo indica falha e ouro indica conclusão. |
| **Missões e conversas** | Crie tarefas, envie mensagens e anexos, responda a perguntas e consulte o histórico. Use um worktree se quiser isolar mudanças. |
| **Arena A/B** | Dê o mesmo desafio a dois ou três modelos em ramos separados e compare os resultados antes de escolher um vencedor. |
| **Esquadrões e Sentinelas** | Organize missões em etapas e programe verificações recorrentes dos seus projetos. |
| **Forja e entrega** | Execute scripts declarados pelo projeto, acompanhe os logs e revise arquivos alterados, PRs e CI. |
| **Docs, tarefas e Obsidian** | Consulte a documentação do projeto e, se quiser, conecte um cofre local do Obsidian. |

| Quadro (Kanban) | Arena A/B |
| :---: | :---: |
| ![Quadro Kanban do CodeCraft](docs/screenshots/board.png) | ![Arena A/B do CodeCraft](docs/screenshots/arena.png) |

## Instalação no Windows

**Você precisa de:** [Git](https://git-scm.com/downloads), [Node.js 24](https://nodejs.org/) com npm e o pacote gratuito **Tiny Swords (Free Pack)**. Para trabalhar com agentes, instale também o [T3 Code para Windows](https://github.com/pingdotgg/t3code/blob/main/docs/user/install.md#desktop-app), abra o aplicativo uma vez para configurar o CLI `t3` e habilite o provedor que pretende usar. A integração sem janela foi testada com T3 Code **0.1.15**.

1. No PowerShell, baixe o CodeCraft:

   ```powershell
   git clone https://github.com/lordaeternus/CodeCraft.git
   cd CodeCraft
   npm ci
   ```

2. Na [página do Tiny Swords](https://pixelfrog-assets.itch.io/tiny-swords), baixe **Tiny Swords (Free Pack)**. Extraia o ZIP de modo que `Buildings`, `Terrain` e `Units` fiquem dentro desta pasta na raiz do CodeCraft:

   ```text
   assets-src/tiny-swords-free-pack/Tiny Swords (Free Pack)/
   ```

   A arte não vem no repositório porque a licença não permite redistribuir o pacote. O atalho abaixo gera os arquivos necessários; se preferir fazer essa etapa manualmente, rode `npm run assets`.

3. Com o servidor do T3 Code rodando, dê dois cliques em `Guarnicao.cmd`. O atalho compila a interface quando necessário e abre o CodeCraft em `http://127.0.0.1:4317`. Para parar o CodeCraft, feche a janela do terminal aberta pelo atalho.

### Usar sem abrir a janela do T3 Code

Feche o aplicativo do T3 Code antes de trocar o modo de execução. Escolha **uma** opção:

| Opção | Comando no PowerShell | O que acontece |
| --- | --- | --- |
| Teste rápido | `t3 serve --host 127.0.0.1` | Inicia o servidor sem abrir o aplicativo nem o navegador. Deixe esse terminal aberto. |
| Uso diário | `t3 service install` | Instala e inicia um serviço em segundo plano. Não precisa deixar um terminal aberto. |

Depois, abra `Guarnicao.cmd` normalmente. No Windows, o serviço roda enquanto você está logado e, por padrão, só aceita conexões locais. Use `t3 service status` para verificar o serviço ou `t3 service uninstall` para removê-lo sem apagar seus projetos e conversas. Consulte a [documentação do serviço do T3 Code](https://github.com/pingdotgg/t3code/blob/main/docs/user/background-service.md).

## Demonstração sem T3 Code

Prepare as dependências e a arte como acima. Abra o `Guarnicao.cmd` no seu computador e depois acesse um dos endereços locais abaixo no navegador (eles só funcionam com o CodeCraft rodando na sua máquina). Nesse modo, as ações usam dados de exemplo: não enviam mensagens para agentes nem alteram projetos.

| Tela | Endereço local |
| --- | --- |
| **Mapa** | `http://127.0.0.1:4317/?demo=1` |
| **Quadro** | `http://127.0.0.1:4317/?demo=1&view=board` |
| **Arena** | `http://127.0.0.1:4317/?demo=1&arena=1` |
| **Heróis em Ofício** | `http://127.0.0.1:4317/?demo=1&heroMotion=1` |
| **Mapa com 156 heróis** | `http://127.0.0.1:4317/?demo=1&stress=1` |
| **Tema Pergaminho** | `http://127.0.0.1:4317/?demo=1&theme=parchment` |

**Atalhos:** `Ctrl+K` abre a busca e as ações rápidas, `Ctrl+D` abre a fila de decisões, `Alt+V` alterna as visões e `Esc` fecha o painel atual. Em uma conversa, digite `/` para ver os comandos disponíveis.

## Dados locais e limites

- O CodeCraft escuta apenas em `127.0.0.1`. Não o exponha à internet nem à rede por proxy ou túnel.
- Configuração, estado local e o token usado para falar com o T3 Code ficam em `data/`, fora do Git. O CodeCraft não pede chaves de provedores: configure suas credenciais no T3 Code ou no provedor correspondente.
- O conector do Obsidian é opcional. O painel do GitHub usa o `gh` autenticado no seu computador para os recursos que dependem dele.
- Para aprovar pedidos de permissão de ferramentas, use a própria interface do T3 Code. O botão **Abrir no T3 Code** no CodeCraft é um atalho para o aplicativo instalado.

## Desenvolvimento

O mapa usa Phaser, os painéis usam React e TypeScript, e o servidor local usa Node.js. O servidor do CodeCraft se comunica com o T3 Code pela API local, pelo CLI oficial e por WebSocket.

```powershell
npm run assets     # Necessário antes da suíte completa de testes
npm run dev        # Sobe servidor e interface com recarga automática
npm run typecheck  # Verifica os tipos
npm test           # Roda a suíte Vitest
npm run build      # Compila a interface em dist/
npm start          # Serve a interface compilada em 127.0.0.1:4317
```

Com `npm run dev`, a interface abre em `http://127.0.0.1:5173`. Use dados de demonstração ou fixtures sintéticas ao relatar problemas; não anexe tokens, logs privados ou conversas reais a uma issue pública.

## Créditos e licenças

- **Cenário:** [Tiny Swords](https://pixelfrog-assets.itch.io/tiny-swords), de Pixel Frog. Baixe da fonte oficial; o pacote não é redistribuído com o CodeCraft.
- **Personagens:** [Universal LPC Spritesheet Character Generator](https://github.com/LiberatedPixelCup/Universal-LPC-Spritesheet-Character-Generator). Veja os [autores e as licenças por camada](public/assets/races/CREDITS.md).
- **Ofícios e marca:** [acessórios dos heróis](public/assets/hero-props/CREDITS.md) e [créditos do logotipo](public/assets/brand/CREDITS.md).

O código do CodeCraft é distribuído sob a [Licença MIT](LICENSE). A arte creditada acima mantém as próprias licenças e não é coberta pela Licença MIT.
