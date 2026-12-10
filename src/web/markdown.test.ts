import { describe, expect, it } from 'vitest';
import { parseInline, parseMarkdown, type Block, type Inline } from './markdown';

const t = (text: string): Inline => ({ type: 'text', text });

describe('parseMarkdown — blocos', () => {
  it('entrada vazia ou estranha não quebra', () => {
    expect(parseMarkdown('')).toEqual([]);
    expect(parseMarkdown('   \n\n  ')).toEqual([]);
    expect(parseMarkdown(undefined as unknown as string)).toEqual([]);
    expect(() => parseMarkdown('[[[[(((( ``` ** __ > - 1. ###\n\t\r\n')).not.toThrow();
  });

  it('títulos de 1 a 6 níveis', () => {
    expect(parseMarkdown('## Parte 4')).toEqual([{ type: 'heading', level: 2, content: [t('Parte 4')] }]);
    expect(parseMarkdown('###### Fundo')[0]).toMatchObject({ type: 'heading', level: 6 });
    expect(parseMarkdown('# Usando C# ##')[0]).toMatchObject({ content: [t('Usando C#')] });
    expect(parseMarkdown('#sem espaço')[0].type).toBe('paragraph');
  });

  it('parágrafos separados por linha em branco e quebra simples', () => {
    const blocks = parseMarkdown('linha um\nlinha dois\n\noutro');
    expect(blocks).toEqual([
      { type: 'paragraph', content: [t('linha um'), { type: 'br' }, t('linha dois')] },
      { type: 'paragraph', content: [t('outro')] },
    ]);
  });

  it('bloco de código mantém o conteúdo literal', () => {
    const blocks = parseMarkdown('antes\n```ts\nconst **a** = `b`;\n\n# nada\n```\ndepois');
    expect(blocks).toEqual([
      { type: 'paragraph', content: [t('antes')] },
      { type: 'code', text: 'const **a** = `b`;\n\n# nada', lang: 'ts' },
      { type: 'paragraph', content: [t('depois')] },
    ]);
  });

  it('bloco de código sem fechamento vai até o fim', () => {
    expect(parseMarkdown('```\nabc\ndef')).toEqual([{ type: 'code', text: 'abc\ndef', lang: '' }]);
    expect(parseMarkdown('~~~ js extra\nconst a = 2;\n~~~')).toEqual([{ type: 'code', text: 'const a = 2;', lang: 'js' }]);
  });

  it('lê tabelas com alinhamento, formatação inline e pipe escapado', () => {
    const source = ['| **Nome** | Meio | Valor |', '| :--- | :---: | ---: |',
      '| *A* \\| B | `c\\|d` | 12 |'];
    expect(parseMarkdown(source.join('\n'))).toEqual([{
      type: 'table', headers: [[{ type: 'strong', children: [t('Nome')] }], [t('Meio')], [t('Valor')]],
      alignments: ['left', 'center', 'right'], rows: [
        [[{ type: 'em', children: [t('A')] }, t(' | B')], [{ type: 'code', text: 'c|d' }], [t('12')]],
      ],
    }]);
  });

  it('não divide a célula num | dentro de crases', () => {
    const source = ['| Campo | Tipo |', '| --- | --- |', '| id | `string | number` |', '| ok | ``a | b`` | x |'];
    expect(parseMarkdown(source.join('\n'))).toEqual([{
      type: 'table', headers: [[t('Campo')], [t('Tipo')]], alignments: ['left', 'left'], rows: [
        [[t('id')], [{ type: 'code', text: 'string | number' }]],
        [[t('ok')], [{ type: 'code', text: 'a | b' }]],
      ],
    }]);
  });

  it('crase sem fechamento não esconde o separador de colunas', () => {
    const [table] = parseMarkdown(['| A | B |', '| - | - |', '| `x | y |'].join('\n'));
    expect(table).toMatchObject({ type: 'table', rows: [[[t('`x')], [t('y')]]] });
  });

  it('mantém o | escapado fora e dentro de crases', () => {
    const [table] = parseMarkdown(['| A | B |', '| --- | --- |', '| a \\| b | `c \\| d` |'].join('\n'));
    expect(table).toMatchObject({ type: 'table', rows: [[[t('a | b')], [{ type: 'code', text: 'c | d' }]]] });
  });

  it('aceita divisores GFM de 1 ou 2 traços', () => {
    expect(parseMarkdown('| A | B |\n| - | -- |\n| 1 | 2 |')[0]).toMatchObject({
      type: 'table', alignments: ['left', 'left'], rows: [[[t('1')], [t('2')]]],
    });
    expect(parseMarkdown('A | B\n:- | -:\n1 | 2')[0]).toMatchObject({ type: 'table', alignments: ['left', 'right'] });
  });

  it('reconhece tabela colada logo depois de um parágrafo', () => {
    const blocks = parseMarkdown(['Resumo:', '| A | B |', '| --- | --- |', '| 1 | 2 |'].join('\n'));
    expect(blocks.map((block) => block.type)).toEqual(['paragraph', 'table']);
  });
  it('aceita tabela sem bordas ou linhas de dados e normaliza colunas de dados', () => {
    expect(parseMarkdown('A | B\n--- | ---\n\nFim.').map((block) => block.type)).toEqual(['table', 'paragraph']);
    expect(parseMarkdown('A | B\n--- | ---\n| x |\n1 | 2 | 3')[0]).toMatchObject({
      type: 'table', rows: [[[t('x')], []], [[t('1')], [t('2')]]],
    });
  });

  it('mostra tentativas de tabela com separador inválido ou colunas incompatíveis como parágrafo', () => {
    for (const source of ['A | B\n-x | ---', '| A | B |\n---', '| A | B |\n| --- | --- | --- |']) {
      expect(parseMarkdown(source)).toEqual([{ type: 'paragraph', content: [t(source.split('\n')[0]), { type: 'br' }, t(source.split('\n')[1])] }]);
    }
  });

  it('lista numerada e com hífen', () => {
    const numbered = parseMarkdown('1. um\n2. dois\n\n3. três')[0] as Extract<Block, { type: 'list' }>;
    expect(numbered).toMatchObject({ type: 'list', ordered: true, start: 1 });
    expect(numbered.items.map((item) => item.content)).toEqual([[t('um')], [t('dois')], [t('três')]]);
    const bullets = parseMarkdown('- a\n* b\n+ c')[0] as Extract<Block, { type: 'list' }>;
    expect(bullets).toMatchObject({ ordered: false });
    expect(bullets.items).toHaveLength(3);
    expect((parseMarkdown('5. cinco')[0] as Extract<Block, { type: 'list' }>).start).toBe(5);
  });

  it('linhas indentadas continuam o item', () => {
    const list = parseMarkdown('- primeiro\n  continua aqui\n- segundo')[0] as Extract<Block, { type: 'list' }>;
    expect(list.items).toHaveLength(2);
    expect(list.items[0].content).toEqual([t('primeiro'), { type: 'br' }, t('continua aqui')]);
    expect(list.items[0].blocks).toEqual([]);
  });

  it('lista aninhada fica dentro do item', () => {
    const list = parseMarkdown('1. pai\n   - filho a\n   - filho b\n2. outro')[0] as Extract<Block, { type: 'list' }>;
    expect(list.items).toHaveLength(2);
    const nested = list.items[0].blocks[0] as Extract<Block, { type: 'list' }>;
    expect(nested).toMatchObject({ type: 'list', ordered: false });
    expect(nested.items.map((item) => item.content)).toEqual([[t('filho a')], [t('filho b')]]);
  });

  it('lista interrompe parágrafo e termina em linha sem recuo', () => {
    const blocks = parseMarkdown('Passos:\n- a\n- b\nfim');
    expect(blocks.map((block) => block.type)).toEqual(['paragraph', 'list', 'paragraph']);
  });

  it('citação e linha horizontal', () => {
    expect(parseMarkdown('> dito\n> por mim')).toEqual([
      { type: 'quote', blocks: [{ type: 'paragraph', content: [t('dito'), { type: 'br' }, t('por mim')] }] },
    ]);
    expect(parseMarkdown('---')).toEqual([{ type: 'rule' }]);
    expect(parseMarkdown('* * *')).toEqual([{ type: 'rule' }]);
  });

  it('aninhamento exagerado não estoura a pilha', () => {
    const deep = Array.from({ length: 3000 }, (_, level) => `${' '.repeat(level * 2)}- item`).join('\n');
    expect(() => parseMarkdown(deep)).not.toThrow();
    expect(() => parseMarkdown('> '.repeat(5000) + 'x')).not.toThrow();
  });
});

describe('parseInline', () => {
  it('negrito com asteriscos e sublinhados', () => {
    expect(parseInline('**Esperado:** ok')).toEqual([{ type: 'strong', children: [t('Esperado:')] }, t(' ok')]);
    expect(parseInline('__forte__')).toEqual([{ type: 'strong', children: [t('forte')] }]);
  });

  it('itálico com asterisco e sublinhado', () => {
    expect(parseInline('*oi* e _tchau_')).toEqual([
      { type: 'em', children: [t('oi')] }, t(' e '), { type: 'em', children: [t('tchau')] },
    ]);
    expect(parseInline('***tudo***')).toEqual([{ type: 'strong', children: [{ type: 'em', children: [t('tudo')] }] }]);
  });

  it('itálico dentro de negrito', () => {
    expect(parseInline('**a *b* c**')).toEqual([
      { type: 'strong', children: [t('a '), { type: 'em', children: [t('b')] }, t(' c')] },
    ]);
  });

  it('código em linha é literal', () => {
    expect(parseInline('veja `C:\\Projetos` e `**x**`')).toEqual([
      t('veja '), { type: 'code', text: 'C:\\Projetos' }, t(' e '), { type: 'code', text: '**x**' },
    ]);
    expect(parseInline('crase `solta')).toEqual([t('crase `solta')]);
  });

  it('link http e https são aceitos', () => {
    expect(parseInline('[site](https://exemplo.com/a?b=1)')).toEqual([
      { type: 'link', href: 'https://exemplo.com/a?b=1', children: [t('site')] },
    ]);
    expect(parseInline('[x](http://localhost:4317)')).toEqual([
      { type: 'link', href: 'http://localhost:4317', children: [t('x')] },
    ]);
  });

  it('link javascript: e outros esquemas viram texto', () => {
    for (const url of ['javascript:alert(1)', 'JavaScript:alert(1)', 'data:text/html,x', 'file:///C:/x', 'docs/a.md', '//evil.com']) {
      const nodes = parseInline(`[clique](${url})`);
      expect(nodes).toEqual([t('clique')]);
      expect(JSON.stringify(nodes)).not.toContain('"link"');
    }
  });

  it('link http com caractere de controle vira texto', () => {
    for (const url of ['https://exemplo.com/' + String.fromCharCode(1), 'https://exemplo.com/' + String.fromCharCode(127), 'http://']) {
      expect(JSON.stringify(parseInline(`[clique](${url})`))).not.toContain('"link"');
    }
  });

  it('colchetes sem link ficam literais', () => {
    expect(parseInline('[ ] tarefa [x] feita [a](')).toEqual([t('[ ] tarefa [x] feita [a](')]);
  });

  it('nomes com sublinhado e caminhos não viram itálico', () => {
    expect(parseInline('arquivo meu_arquivo_final.txt')).toEqual([t('arquivo meu_arquivo_final.txt')]);
    expect(parseInline('C:\\ProjetosExemplo\\meu_app\\_dados')).toEqual([t('C:\\ProjetosExemplo\\meu_app\\_dados')]);
    expect(parseInline('C:\\ProjetosExemplo\\*.txt')).toEqual([t('C:\\ProjetosExemplo\\*.txt')]);
    expect(parseInline('src/**/*.ts')).toEqual([t('src/**/*.ts')]);
    expect(parseInline('2 * 3 * 4')).toEqual([t('2 * 3 * 4')]);
    expect(parseInline('_aberto sem fechar')).toEqual([t('_aberto sem fechar')]);
    expect(parseInline('**sem fechar')).toEqual([t('**sem fechar')]);
  });

  it('muitos marcadores sem par não deixam a análise lenta', () => {
    const started = Date.now();
    parseInline('*a '.repeat(20000) + '_b '.repeat(20000) + '`c '.repeat(20000) + '[d '.repeat(20000));
    expect(Date.now() - started).toBeLessThan(2000);
  });
});
