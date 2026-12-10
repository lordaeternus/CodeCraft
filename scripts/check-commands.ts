// Confere o canal de comandos mandando parar uma conversa que NÃO existe.
// Uso: npx tsx scripts/check-commands.ts
import path from 'node:path';
import { createRunT3, resolveT3Cli, t3Home } from '../src/server/t3/cli';
import { dispatchCommand } from '../src/server/t3/commands';
import { readT3Runtime } from '../src/server/t3/runtime';
import { fileTokenStore, getToken } from '../src/server/t3/token';

const home = t3Home();
const paths = resolveT3Cli(home);
const runtime = readT3Runtime(home);
if (!paths || !runtime) { console.log('T3 Code fechado ou CLI não encontrado.'); process.exit(1); }
const store = fileTokenStore(path.resolve(import.meta.dirname, '..', 'data', 't3-token.json'));
const token = await getToken(createRunT3(paths), store, new Date());
if (!token) { console.log('Não consegui emitir o token.'); process.exit(1); }
const result = await dispatchCommand(runtime.origin, token.token, { type: 'thread.stop', threadId: 'guarnicao-conferencia-nao-existe' });
console.log(JSON.stringify(result));
