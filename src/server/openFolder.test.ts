import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { createFolderOpener, folderOpener, type Launch, type LaunchedProcess } from './openFolder';

class FakeProcess extends EventEmitter implements LaunchedProcess {
  unref = vi.fn();
}

describe('abridor de pastas', () => {
  it.each([
    ['win32', 'explorer.exe', false],
    ['darwin', 'open', true],
    ['linux', 'xdg-open', true],
  ] as const)('%s usa %s', (platform, file, windowsHide) => {
    expect(folderOpener(platform)).toEqual({ file, windowsHide });
  });

  it('cria o processo com a pasta como único argumento (sem shell) e solta o processo', async () => {
    const child = new FakeProcess();
    const launch = vi.fn<Launch>(() => child);
    const opened = createFolderOpener('win32', launch)('C:\\ProjetosExemplo\\App');
    child.emit('spawn');
    expect(await opened).toEqual({ ok: true });
    expect(launch).toHaveBeenCalledExactlyOnceWith('explorer.exe', ['C:\\ProjetosExemplo\\App'], { windowsHide: false });
    expect(child.unref).toHaveBeenCalledOnce();
  });

  it('falha de criação do processo vira erro, não exceção', async () => {
    const child = new FakeProcess();
    const opened = createFolderOpener('linux', () => child)('/tmp/projeto');
    child.emit('error', new Error('spawn xdg-open ENOENT'));
    expect(await opened).toEqual({ ok: false, error: 'Não consegui abrir a pasta no gerenciador de arquivos.' });
  });

  it('lançamento síncrono que estoura também vira erro', async () => {
    const opened = createFolderOpener('darwin', () => { throw new Error('falhou'); })('/tmp/projeto');
    expect(await opened).toMatchObject({ ok: false });
  });
});
