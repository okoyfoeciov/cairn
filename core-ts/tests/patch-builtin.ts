import { syncBuiltinESMExports } from 'node:module'
import type { TestContext } from 'node:test'

/** Replaces functions of a Node module for one test, or until the returned
 *  function is called. Code that imported them by name gets the new ones too. */
export function patchBuiltin<M extends object>(t: TestContext, module: M, fakes: Partial<M>): () => void {
  const real = Object.fromEntries(
    Object.keys(fakes).map((name) => [name, module[name as keyof M]])
  ) as Partial<M>
  const put = (functions: Partial<M>): void => {
    Object.assign(module, functions)
    syncBuiltinESMExports()
  }
  const restore = (): void => put(real)
  t.after(restore)
  put(fakes)
  return restore
}
