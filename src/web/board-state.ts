import { createContext, useContext, type KeyboardEvent } from 'react'

interface BoardState {
  selected: string | null
  focused: string | null
  related: Set<string>
  intro: boolean
  reduced: boolean
  hover: (id: string | null) => void
  select: (id: string, events?: boolean, keyboard?: boolean) => void
  navigate: (event: KeyboardEvent, id: string) => void
}

export const BoardContext = createContext<BoardState>({
  selected: null, focused: null, related: new Set(), intro: false, reduced: false,
  hover: () => {}, select: () => {}, navigate: () => {},
})
export const useBoard = () => useContext(BoardContext)
