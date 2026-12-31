export type RecoveryItem = { id: string; name: string; time: number; broken: boolean; unavailable?: boolean };
export interface RecoveryBridge {
  recoveryList(): Promise<RecoveryItem[]>;
  recoveryRead(id: string): Promise<Uint8Array>;
  recoveryUse(id: string | null): Promise<void>;
  recoveryWrite(id: string, name: string, bytes: Uint8Array): Promise<void>;
  recoveryRemove(id: string): Promise<void>;
}
export type UpdateEntry = { version: string; date?: string; notes: string[]; topics?: string[] };
export type UpdatePrompt = { id: number; version: string; currentVersion: string; entries: UpdateEntry[] };
declare global {
  interface Window {
    __jaegeulRefreshDirtyBeforeClose?(): Promise<boolean>;
    hancraft?: Partial<RecoveryBridge> & {
      reportError?(kind: 'error' | 'unhandledrejection', stack?: string): void;
      platform: string;
      productInfo?(): Promise<{ version: string; copyright: string; productKey?: string }>;
      sendFeedback?(value: { requestId: string; message: string }): Promise<{ status: 'accepted'; feedbackId: string }>;
      openFile(): Promise<{ name: string; path: string; bytes: number[]; revision?: string; targetKey?: string } | null>;
      takeOpenFile?(): Promise<{ name: string; path: string; bytes: number[]; revision?: string; targetKey?: string } | { error: string } | null>;
      onOpenFileAvailable?(callback: () => void): () => void;
      saveFile(bytes: number[], suggestedName: string, options?: { mode: 'save' | 'saveAs'; path?: string; revision?: string; targetKey?: string; unprotectedCopy?: boolean }): Promise<{ path: string; name: string; revision?: string; targetKey?: string } | null>;
      exportPdf(): Promise<string | null>;
      printDocument?(): Promise<{ canceled: boolean }>;
      listFonts?(): Promise<string[]>;
      closeAfterSave?(): Promise<void>;
      quitAfterSave?(): Promise<void>;
      quitForUpdate?(): Promise<void>;
      takeUpdatePrompt?(): Promise<UpdatePrompt | null>;
      answerUpdate?(id: number, accepted: boolean): Promise<void>;
      onUpdateAvailable?(callback: () => void): () => void;
      editAction(action: 'cut' | 'copy' | 'paste'): Promise<void>;
      studioEditAction?(action: 'cut' | 'copy' | 'paste' | 'selectAll' | 'undo' | 'redo'): Promise<{ ok: boolean; reason?: string; message?: string }>;
      onCommand(callback: (id: string) => void): () => void;
    };
  }
}
