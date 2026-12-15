'use client'
import { createContext, useContext, type ReactNode } from 'react'

export type OS = 'mac' | 'windows' | 'linux'

const Ctx = createContext<OS>('mac')

/** Tells every screen which system Take One runs on. The studio and its window are always on the same computer. */
export function ComputerProvider({ os, children }: { os: OS; children: ReactNode }) {
  return <Ctx.Provider value={os}>{children}</Ctx.Provider>
}

/** How the screens name this computer: "this Mac", "this PC" or "this computer" (and capitalised). */
export function useComputer(): { os: OS; here: string; Here: string } {
  const os = useContext(Ctx)
  const name = os === 'mac' ? 'Mac' : os === 'windows' ? 'PC' : 'computer'
  return { os, here: `this ${name}`, Here: `This ${name}` }
}
