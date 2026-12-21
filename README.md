# Muon CAD web assembly

This repository assembles the browser build from the [Muon fork of SolidCraft](https://github.com/Muon-3D/solidcraft).
The CAD code, build instructions and asset audit live in that checkout.

To assemble a local Trunk release without contacting a remote service:

```sh
bash assemble.sh site --local ../solidcraft/dist/web
```

Serve the assembled directory on localhost to exercise browser storage and installation.
The assembly checks the Muon CAD product title, manifest and mark before copying the build.
The release path selects a stable release or release candidate from the Muon fork
and verifies its release checksum before assembly. The source fork must first publish
a branded release artifact before the existing workflow can publish Muon CAD.

The historical design migration files in `extra/` document the upstream SolidCraft
origin transition. They are kept in source for reference. Open an exported `.sc`
file in Muon CAD to move a design between origins.
