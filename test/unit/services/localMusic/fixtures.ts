import type { LocalSong } from '@/types';
import { EMBEDDED_METADATA_VERSION } from '@/services/localMusic/pathAndSnapshot';

// Shared in-memory directory/file handle fixtures and song builders for localMusic submodule unit tests.

export interface FakeFileOptions {
    content?: BlobPart;
    lastModified?: number;
    type?: string;
}

export class FakeFileHandle {
    kind = 'file' as const;
    name: string;
    private readonly file: File;

    constructor(name: string, options: FakeFileOptions = {}) {
        this.name = name;
        this.file = new File([options.content ?? 'audio'], name, {
            type: options.type ?? 'audio/mpeg',
            lastModified: options.lastModified ?? 1000,
        });
    }

    async getFile(): Promise<File> {
        return this.file;
    }
}

export class UnreadableFileHandle {
    kind = 'file' as const;
    name: string;
    private readonly error: Error;

    constructor(name: string, error = new Error(`Unreadable file ${name}`)) {
        this.name = name;
        this.error = error;
    }

    async getFile(): Promise<File> {
        throw this.error;
    }
}

export type FakeFsEntry = FakeDirectoryHandle | UnreadableDirectoryHandle | FakeFileHandle | UnreadableFileHandle;

export class FakeDirectoryHandle {
    kind = 'directory' as const;
    private readonly entries: FakeFsEntry[];

    constructor(
        public name: string,
        entries: FakeFsEntry[] = [],
        private readonly sameEntryToken = name,
    ) {
        this.entries = entries;
    }

    async *values(): AsyncIterableIterator<FakeFsEntry> {
        for (const entry of this.entries) {
            yield entry;
        }
    }

    async getDirectoryHandle(name: string): Promise<FakeDirectoryHandle | UnreadableDirectoryHandle> {
        const entry = this.entries.find(item => item.kind === 'directory' && item.name === name);
        if (!entry || entry.kind !== 'directory') {
            throw new Error(`Missing directory ${name}`);
        }
        return entry;
    }

    async getFileHandle(name: string): Promise<FakeFileHandle | UnreadableFileHandle> {
        const entry = this.entries.find(item => item.kind === 'file' && item.name === name);
        if (!entry || entry.kind !== 'file') {
            throw new Error(`Missing file ${name}`);
        }
        return entry;
    }

    async queryPermission(): Promise<PermissionState> {
        return 'granted';
    }

    async requestPermission(): Promise<PermissionState> {
        return 'granted';
    }

    async isSameEntry(other: FileSystemHandle): Promise<boolean> {
        return other instanceof FakeDirectoryHandle && other.sameEntryToken === this.sameEntryToken;
    }
}

export class UnreadableDirectoryHandle {
    kind = 'directory' as const;
    private readonly error: Error;
    private readonly partialEntries: FakeFsEntry[];

    constructor(
        public name: string,
        options: { error?: Error; partialEntries?: FakeFsEntry[]; } = {},
    ) {
        this.error = options.error ?? new Error(`Unreadable directory ${name}`);
        this.partialEntries = options.partialEntries ?? [];
    }

    async *values(): AsyncIterableIterator<FakeFsEntry> {
        for (const entry of this.partialEntries) {
            yield entry;
        }
        throw this.error;
    }

    async getDirectoryHandle(name: string): Promise<FakeDirectoryHandle> {
        throw new Error(`Unreadable directory ${this.name}: cannot open ${name}`);
    }

    async getFileHandle(name: string): Promise<FakeFileHandle> {
        throw new Error(`Unreadable directory ${this.name}: cannot open ${name}`);
    }

    async queryPermission(): Promise<PermissionState> {
        return 'granted';
    }

    async requestPermission(): Promise<PermissionState> {
        return 'granted';
    }

    async isSameEntry(): Promise<boolean> {
        return false;
    }
}

export const asDirHandle = (handle: FakeDirectoryHandle | UnreadableDirectoryHandle): FileSystemDirectoryHandle => (
    handle as unknown as FileSystemDirectoryHandle
);

export const asFileHandle = (handle: FakeFileHandle | UnreadableFileHandle): FileSystemFileHandle => (
    handle as unknown as FileSystemFileHandle
);

export const createLocalSong = (overrides: Partial<LocalSong> & { id: string; filePath: string; }): LocalSong => {
    const segments = overrides.filePath.split('/');
    const fileName = segments[segments.length - 1] ?? 'Track.mp3';
    const folderName = segments.slice(0, -1).join('/');
    const title = fileName.replace(/\.[^.]+$/, '');
    return {
        fileName,
        duration: 180000,
        fileSize: 1024,
        mimeType: 'audio/mpeg',
        addedAt: 1000,
        title,
        titleOrigin: 'import',
        importedMetadata: {
            title,
            titleSource: 'filename',
            artistNames: [],
        },
        folderName,
        embeddedMetadataVersion: EMBEDDED_METADATA_VERSION,
        ...overrides,
    };
};
