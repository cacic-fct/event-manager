export const eventEditorSections = [
  { id: 'team', label: 'Equipe', icon: 'groups' },
  { id: 'notices', label: 'Enviar aviso', icon: 'send' },
  { id: 'instructions', label: 'Orientações aos inscritos', icon: 'info' },
  { id: 'materials', label: 'Materiais', icon: 'folder_open' },
] as const;

export type EventEditorSection = (typeof eventEditorSections)[number]['id'];
