import { spawn } from 'node:child_process';

export type OpenFolderResult = { ok: true } | { ok: false; error: string };
/** Abre uma pasta (já validada e resolvida) no gerenciador de arquivos do sistema. */
export type OpenFolder = (folder: string) => Promise<OpenFolderResult>;

/** O mínimo que o abridor usa do processo criado; permite um dublê nos testes sem abrir nada de verdade. */
export interface LaunchedProcess {
  once(event: 'spawn', listener: () => void): unknown;
  once(event: 'error', listener: (error: Error) => void): unknown;
  unref(): void;
}
export type Launch = (file: string, args: string[], options: { windowsHide: boolean }) => LaunchedProcess;

export function folderOpener(platform: NodeJS.Platform): { file: string; windowsHide: boolean } {
  if (platform === 'win32') return { file: 'explorer.exe', windowsHide: false };
  return { file: platform === 'darwin' ? 'open' : 'xdg-open', windowsHide: true };
}

// stdio ignorado: nenhum pipe fica preso ao servidor (o gerenciador de arquivos pode continuar aberto indefinidamente).
// O explorer.exe devolve código 1 mesmo quando abre a pasta: só o erro de criação do processo importa.
const defaultLaunch: Launch = (file, args, options) => spawn(file, args, { ...options, shell: false, stdio: 'ignore' });

/** Sem shell e sem esperar o processo terminar: o resultado é "o processo foi criado" ou "não deu para criá-lo". */
export function createFolderOpener(platform: NodeJS.Platform = process.platform, launch: Launch = defaultLaunch): OpenFolder {
  return folder => new Promise(resolve => {
    const { file, windowsHide } = folderOpener(platform);
    const failed = () => resolve({ ok: false, error: 'Não consegui abrir a pasta no gerenciador de arquivos.' });
    try {
      const child = launch(file, [folder], { windowsHide });
      child.once('error', failed);
      child.once('spawn', () => {
        child.unref();
        resolve({ ok: true });
      });
    } catch {
      failed();
    }
  });
}

export const openFolder: OpenFolder = createFolderOpener();
