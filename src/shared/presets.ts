import type { SentinelPresetKind, SquadRecipe, SquadStageRecipe } from './types';

const stage = (value: Omit<SquadStageRecipe, 'provider' | 'model' | 'reasoning'>): SquadStageRecipe => ({
  provider: '', model: '', reasoning: '', ...value,
});

// O motor acrescenta ao fim do prompt do revisor como entregar o veredito (JSON estruturado ou a linha VEREDITO).
const reviewer = (targetStageIndex: number) => stage({
  id: 'revisao', name: 'Revisão adversarial', role: 'revisor', gateBeforeNext: 'auto', worktreeMode: 'reuse_prev',
  reviewLoop: { targetStageIndex, maxRounds: 2 },
  promptTemplate: 'Revise a entrega para o objetivo abaixo. Inspecione o ramo {{ramo}} na pasta {{worktree}} em modo somente leitura. '
    + 'Não edite arquivos nem altere o ramo. Procure bugs e regressões e cite evidências.\n\n'
    + 'Objetivo:\n{{objetivo}}\n\nResumo da implementação:\n{{saida_anterior}}\n\nArquivos informados:\n{{arquivos}}\n\n'
    + 'Alterações reais no ramo (resumo do Git):\n{{diff_resumo}}',
});

export const BUILTIN_RECIPES: SquadRecipe[] = [
  {
    id: 'entrega-completa', name: 'Entrega Completa — Líder → Implementador → Revisor', builtIn: true,
    description: 'Planeja, implementa no ramo isolado e revisa antes da entrega.',
    stages: [
      stage({
        id: 'plano', name: 'Planejamento', role: 'lider', gateBeforeNext: 'manual', worktreeMode: 'none',
        promptTemplate: 'Analise o código e proponha um plano claro em português, com passos, verificações e riscos. '
          + 'Não edite código ainda.\n\nObjetivo:\n{{objetivo}}',
      }),
      stage({
        id: 'implementacao', name: 'Implementação', role: 'implementador', gateBeforeNext: 'auto', worktreeMode: 'create',
        promptTemplate: 'Implemente a entrega completa no ramo isolado. Rode a checagem de tipos, os testes e o build; '
          + 'faça commit no ramo isolado e resuma as alterações e verificações.\n\nObjetivo:\n{{objetivo}}\n\nPlano aprovado:\n{{saida_anterior}}',
      }),
      reviewer(1),
    ],
  },
  {
    id: 'caca-bug', name: 'Caça-Bug Rápido — Diagnóstico & Correção → Revisor', builtIn: true,
    description: 'Diagnostica e corrige um bug no ramo isolado, com revisão adversarial.',
    stages: [
      stage({
        id: 'correcao', name: 'Diagnóstico e correção', role: 'implementador', gateBeforeNext: 'auto', worktreeMode: 'create',
        promptTemplate: 'Identifique a causa, corrija o bug no ramo isolado e rode as verificações relevantes. '
          + 'Faça commit no ramo isolado e resuma as alterações.\n\nObjetivo:\n{{objetivo}}',
      }),
      reviewer(0),
    ],
  },
  {
    id: 'auditoria-leitura', name: 'Auditoria de Projeto (Somente Leitura)', builtIn: true,
    description: 'Investiga problemas técnicos e consolida um plano sem editar arquivos.',
    stages: [
      stage({
        id: 'investigacao', name: 'Investigação técnica', role: 'batedor', gateBeforeNext: 'auto', worktreeMode: 'none',
        promptTemplate: 'Investigue problemas técnicos, cite evidências e não edite arquivos.\n\nObjetivo:\n{{objetivo}}',
      }),
      stage({
        id: 'consolidacao', name: 'Plano de ação', role: 'lider', gateBeforeNext: 'auto', worktreeMode: 'none',
        promptTemplate: 'Consolide um plano de ação em português simples. Não edite arquivos.\n\nObjetivo:\n{{objetivo}}'
          + '\n\nResultados da investigação:\n{{saida_anterior}}',
      }),
    ],
  },
  {
    id: 'pr-pronto', name: 'PR Pronto — Implementador → Revisor com diff real → Portão de Entrega', builtIn: true,
    description: 'Implementa no ramo isolado, revisa com veredito estruturado e o diff real (até 2 rodadas) e prepara a entrega do PR.',
    stages: [
      stage({
        id: 'implementacao', name: 'Implementação', role: 'implementador', gateBeforeNext: 'auto', worktreeMode: 'create',
        promptTemplate: 'Implemente a entrega no ramo isolado, em commits pequenos e claros. Rode a checagem de tipos, os testes e o build; '
          + 'faça commit no ramo isolado e resuma as alterações e o resultado de cada verificação.\n\nObjetivo:\n{{objetivo}}',
      }),
      stage({
        id: 'revisao', name: 'Revisor Adversarial', role: 'revisor', gateBeforeNext: 'manual', worktreeMode: 'reuse_prev',
        reviewLoop: { targetStageIndex: 0, maxRounds: 2 },
        promptTemplate: 'Faça uma revisão adversarial da entrega para o objetivo abaixo. Inspecione o ramo {{ramo}} na pasta {{worktree}} '
          + 'em modo somente leitura; não edite arquivos nem altere o ramo. Confira o código real alterado, não só o resumo do implementador. '
          + 'Procure bugs, regressões, falta de testes e riscos de segurança, e cite o arquivo de cada achado.\n\n'
          + 'Objetivo:\n{{objetivo}}\n\nResumo da implementação:\n{{saida_anterior}}\n\nArquivos informados:\n{{arquivos}}\n\n'
          + 'Alterações reais no ramo (resumo do Git):\n{{diff_resumo}}',
      }),
      stage({
        id: 'entrega', name: 'Portão de Entrega / PR', role: 'lider', gateBeforeNext: 'auto', worktreeMode: 'reuse_prev',
        promptTemplate: 'Prepare a entrega do ramo {{ramo}} (pasta {{worktree}}) em modo somente leitura: não edite arquivos, não faça commit nem push '
          + 'e não abra o PR. Escreva em português o título sugerido, a descrição do PR (o que mudou e por quê), as verificações que passaram, '
          + 'os riscos conhecidos e os pontos que o comandante deve conferir antes de aceitar.\n\n'
          + 'Objetivo:\n{{objetivo}}\n\nResultado da revisão:\n{{saida_anterior}}',
      }),
    ],
  },
  {
    id: 'refatoracao-segura', name: 'Refatoração Segura — Mapeador → Refatorador → Revisor de Regressão', builtIn: true,
    description: 'Mapeia o código sem editar, refatora no ramo isolado e revisa regressões com o diff real.',
    stages: [
      stage({
        id: 'mapeamento', name: 'Mapeador (somente leitura)', role: 'batedor', gateBeforeNext: 'manual', worktreeMode: 'none',
        promptTemplate: 'Mapeie o código afetado pela refatoração abaixo, em modo somente leitura: não edite arquivos. Liste os arquivos e '
          + 'símbolos envolvidos, quem os usa, os testes que os cobrem, as lacunas de cobertura e os riscos de regressão.\n\nObjetivo:\n{{objetivo}}',
      }),
      stage({
        id: 'refatoracao', name: 'Refatorador', role: 'implementador', gateBeforeNext: 'auto', worktreeMode: 'create',
        promptTemplate: 'Refatore no ramo isolado sem mudar o comportamento. Faça passos pequenos, rode a checagem de tipos e os testes a cada passo, '
          + 'rode o build no fim, faça commit no ramo isolado e resuma o que mudou.\n\nObjetivo:\n{{objetivo}}\n\nMapa do código:\n{{saida_anterior}}',
      }),
      stage({
        id: 'regressao', name: 'Revisor de Regressão', role: 'revisor', gateBeforeNext: 'auto', worktreeMode: 'reuse_prev',
        reviewLoop: { targetStageIndex: 1, maxRounds: 2 },
        promptTemplate: 'Revise a refatoração do ramo {{ramo}} na pasta {{worktree}} em modo somente leitura; não edite arquivos nem altere o ramo. '
          + 'Procure mudanças de comportamento, regressões, testes removidos ou enfraquecidos e código morto deixado para trás, citando o arquivo.\n\n'
          + 'Objetivo:\n{{objetivo}}\n\nResumo da refatoração:\n{{saida_anterior}}\n\nArquivos informados:\n{{arquivos}}\n\n'
          + 'Alterações reais no ramo (resumo do Git):\n{{diff_resumo}}',
      }),
    ],
  },
];

const status = '\n\nComece a resposta com STATUS: OK, STATUS: ATENCAO ou STATUS: CRITICO.';

export const SENTINEL_PRESETS = [
  { kind: 'saude_codigo', name: 'Guarda de Saúde', prompt: 'Confira o git status e a saúde dos testes e do build. Só execute verificações que não criem nem alterem arquivos; se não for possível, informe o que não pôde verificar. Não altere nada.' + status },
  { kind: 'pendencias_obsidian', name: 'Patrulha de Pendências', prompt: 'Compare a nota de Memória deste projeto no Obsidian com o código atual. Sugira a próxima pendência mais valiosa e explique por quê. Se a nota não estiver disponível, informe isso. Não altere arquivos nem o cofre.' + status },
  { kind: 'seguranca_rapida', name: 'Auditoria de Segurança Rápida', prompt: 'Faça uma revisão defensiva e estática do projeto. Procure segredos expostos, arquivos temporários esquecidos e riscos óbvios. Informe a localização e recomende correções, sem reproduzir segredos, testar exploração, acessar serviços externos ou alterar arquivos.' + status },
] satisfies { kind: Exclude<SentinelPresetKind, 'personalizada'>; name: string; prompt: string }[];
