# Upstream Android release tooling

OpenRead only builds Web and PWA. These inherited Android files are not needed
to build or deploy OpenRead. The Android declaration tests still read the
upstream Play release script; keep its flavor selection and listing paths intact.
For upstream app releases, see [Readest](https://github.com/readest/readest) and
the [Android listing notes](metadata/README.md).
