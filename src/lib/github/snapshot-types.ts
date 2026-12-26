export type RepositoryCoordinates = {
  owner: string;
  name: string;
  fullName: string;
};

export type SnapshotChangedFile = {
  filename: string;
  previousFilename?: string;
  status: string;
};

export type PullRequestSnapshotInput = {
  base: {
    repository: RepositoryCoordinates;
    sha: string;
  };
  head: {
    repository: RepositoryCoordinates | null;
    sha: string;
  };
  changedFiles: SnapshotChangedFile[];
  changedFilesLimited: boolean;
};

export type SnapshotFileContent = {
  path: string;
  version: "base" | "head";
  content: string;
};
