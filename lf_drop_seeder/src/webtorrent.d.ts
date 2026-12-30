declare module "webtorrent" {
  export interface SeedOptions {
    name?: string;
    announceList?: string[][];
    private?: boolean;
    createdBy?: string;
  }

  export interface SeededTorrent {
    infoHash: string;
    magnetURI: string;
    torrentFile: Uint8Array;
    numPeers: number;
    uploadSpeed: number;
    length: number;
    once(event: "error", cb: (err: Error) => void): this;
    destroy(opts?: { destroyStore?: boolean }, cb?: () => void): void;
  }

  export default class WebTorrent {
    constructor(opts?: Record<string, unknown>);
    uploadSpeed: number;
    seed(
      input: string | Buffer | Uint8Array,
      opts?: SeedOptions,
      onseed?: (torrent: SeededTorrent) => void
    ): SeededTorrent;
    add(
      torrentId: string | Uint8Array,
      opts?: Record<string, unknown>,
      ontorrent?: (torrent: SeededTorrent) => void
    ): SeededTorrent;
    on(event: "error", cb: (err: Error | string) => void): this;
    on(event: string, cb: (...args: unknown[]) => void): this;
    destroy(cb?: () => void): void;
  }
}
