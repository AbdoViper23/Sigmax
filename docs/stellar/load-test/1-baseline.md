# Run 1: before fair allocation (entry and close)

Started 2026-12-06T17:51:06.233Z, finished 2026-12-06T17:56:13.563Z. testnet, factory `CCKUVEBZVESWSLUD2DSOOLS5FGBASH6IJLWTV3LUFZLHYFLKSNBQZ7OY`, pool `CDVB6O3WX24AAZ77SQRN52ABU4ECB66N36FG5BFVPTV54DPG3V6MOTOD`. 50 vaults, leader `GB4WD4GAGH2IX2MZI5MSTTI4AU5UPOMRZDTMWKYJMQ4LLY7LCHP6EEXD`, relayer `GAYYIQZWRTQEP4XMPRSVKSXXRI3ANCXDWOA4BX6YF2HG5H3M5TTQ2VDS`, code 2ddfdba+dirty.

Prices are USDC per XLM. Cost is the fill against the Reflector price read just before the commit, in bps: positive means worse for the vault (paid more on a buy, received less on a sell). Times are ledger close times, counted from the commit transaction's ledger.

## entry signal `92b51d9f971e202e…`

| Metric | Value |
| --- | --- |
| Size | 5000 bps |
| Job | done |
| Commit | ledger 6111164, [5e581a78…](https://stellar.expert/explorer/testnet/tx/5e581a780e5b0ed2c84b40675ac3e2de1af653b4f34e575f92ca0f5ed280cfd9) |
| Vaults | 50 in the fleet, 50 results in the job |
| Submitted / skipped / failed / missing | 18 / 32 / 0 / 0 |
| Skip reasons | 32× pool price is outside the vault's oracle band |
| Fail reasons | none |
| Commit to first fill | 20 s (ledger 6111168) |
| Commit to last fill | 160 s (ledger 6111196) |
| Ledgers spanned by fills | 29 |
| Wall time, commit to job end | 222 s |
| Total in | 180.0 USDC |
| Total out | 1470.667536 XLM |
| Average fill price | 0.122393 |
| Fill price range | 0.120267 to 0.124560 |
| Cost vs oracle, median / worst | 291.0 / 472.2 bps |
| Market before | 9531.8876351 USDC / 80139.9080526 XLM; pool 0.118941, oracle 0.118943 USDC/XLM (pool -0 bps off); ledger 6111163 |
| Market after | 9710.9876351 USDC / 78669.2405166 XLM; pool 0.123441, oracle 0.118943 USDC/XLM (pool 378 bps off); ledger 6111208 |

### Per vault (entry)

| # | Vault | Status | In | Min out | Out | Price | Cost bps | Ledger | +s | Tries | Tx or reason |
| ---: | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 0 | `CBCVNXUMFA…` | submitted | 10.0 USDC | 82.7327325 XLM | 83.1484749 XLM | 0.120267 | 111.3 | 6111168 | 20 | 1 | [b88a4269…](https://stellar.expert/explorer/testnet/tx/b88a4269b7c8d7c457df9d8fd83bf4316a0ddae96b6147674e94c4aa3bfd3a9e) |
| 1 | `CDWUPWZE3V…` | submitted | 10.0 USDC | 82.560801 XLM | 82.9756794 XLM | 0.120517 | 132.4 | 6111169 | 25 | 1 | [2dd0b180…](https://stellar.expert/explorer/testnet/tx/2dd0b180ea930b614eb2b8fb21e666e1593c22a5d6e9236ec45ba22d393ec2e8) |
| 2 | `CBDY7L3ZVZ…` | submitted | 10.0 USDC | 82.3894052 XLM | 82.8034224 XLM | 0.120768 | 153.4 | 6111171 | 35 | 1 | [f9ee05d8…](https://stellar.expert/explorer/testnet/tx/f9ee05d81c4edfba6eef389eae5cdb8ccd86a24fbea0aed464032bb9e8d16f5e) |
| 3 | `CDMGSTBPKF…` | submitted | 10.0 USDC | 81.5403871 XLM | 81.9501378 XLM | 0.122025 | 259.2 | 6111178 | 70 | 1 | [8dd113bf…](https://stellar.expert/explorer/testnet/tx/8dd113bf0dc785310683f8d0fff19cd203048c8d9bd572b4240faf905cada6e7) |
| 4 | `CB4KOTC5FG…` | submitted | 10.0 USDC | 81.0372655 XLM | 81.444488 XLM | 0.122783 | 322.9 | 6111183 | 95 | 1 | [7846f684…](https://stellar.expert/explorer/testnet/tx/7846f684b2d704c8620aae05fd546af599eb3553bc3028b9875eaae174fcb2fa) |
| 5 | `CAGYIRVRFK…` | submitted | 10.0 USDC | 80.0449038 XLM | 80.4471395 XLM | 0.124305 | 450.8 | 6111194 | 150 | 1 | [f218b654…](https://stellar.expert/explorer/testnet/tx/f218b6546713e816fb17390fe6b10ad6cd62e889b53263b7df9b2d604d9f99e7) |
| 6 | `CC6HC4YQDB…` | skipped |  |  |  |  |  |  |  | 1 | pool price is outside the vault's oracle band |
| 7 | `CAIRK2TQ7G…` | skipped |  |  |  |  |  |  |  | 1 | pool price is outside the vault's oracle band |
| 8 | `CBFTDDFJYA…` | skipped |  |  |  |  |  |  |  | 1 | pool price is outside the vault's oracle band |
| 9 | `CCFT4XIP3O…` | skipped |  |  |  |  |  |  |  | 1 | pool price is outside the vault's oracle band |
| 10 | `CBFKH724II…` | submitted | 10.0 USDC | 82.0482126 XLM | 82.4605152 XLM | 0.121270 | 195.7 | 6111174 | 50 | 1 | [7df38ba9…](https://stellar.expert/explorer/testnet/tx/7df38ba9e4b4614363241907245049aad921758dfe1637e5db7d9c92a8ec956f) |
| 11 | `CB54RDR7OA…` | submitted | 10.0 USDC | 81.2044537 XLM | 81.6125163 XLM | 0.122530 | 301.6 | 6111181 | 85 | 1 | [6f12846b…](https://stellar.expert/explorer/testnet/tx/6f12846bf8e282cedc62d1155f6d53f1b000766a40c536b9ad8d11c6a71b2852) |
| 12 | `CCSP4XT6XO…` | submitted | 10.0 USDC | 80.3736542 XLM | 80.777542 XLM | 0.123797 | 408.1 | 6111190 | 130 | 1 | [fb6b34c1…](https://stellar.expert/explorer/testnet/tx/fb6b34c1b6673e541b9b839e1a28ea7444e783f8c5adf300f91bf733eea84969) |
| 13 | `CC6BTC55AL…` | skipped |  |  |  |  |  |  |  | 1 | pool price is outside the vault's oracle band |
| 14 | `CC6SOEDGNL…` | skipped |  |  |  |  |  |  |  | 1 | pool price is outside the vault's oracle band |
| 15 | `CB7AG5QY4B…` | skipped |  |  |  |  |  |  |  | 1 | pool price is outside the vault's oracle band |
| 16 | `CDH6AXQU3L…` | skipped |  |  |  |  |  |  |  | 1 | pool price is outside the vault's oracle band |
| 17 | `CCSZYKZY5D…` | skipped |  |  |  |  |  |  |  | 1 | pool price is outside the vault's oracle band |
| 18 | `CD42PQEJEW…` | skipped |  |  |  |  |  |  |  | 1 | pool price is outside the vault's oracle band |
| 19 | `CBOHPP55K3…` | skipped |  |  |  |  |  |  |  | 1 | pool price is outside the vault's oracle band |
| 20 | `CDN64WW6YQ…` | submitted | 10.0 USDC | 82.2185431 XLM | 82.6317017 XLM | 0.121019 | 174.5 | 6111173 | 45 | 1 | [7445cfe1…](https://stellar.expert/explorer/testnet/tx/7445cfe1ead5fa425e1f0f952dc1eb12347cbebf0b8daad86ce0dbb7ee67b47e) |
| 21 | `CBB4XDA27G…` | submitted | 10.0 USDC | 81.3721601 XLM | 81.7810655 XLM | 0.122278 | 280.4 | 6111180 | 80 | 1 | [bb5f3237…](https://stellar.expert/explorer/testnet/tx/bb5f323707a8d3cd99d3394f38691097235e15e7437118d5039a260ae408ddcf) |
| 22 | `CB6QIBH7CW…` | submitted | 10.0 USDC | 80.8705937 XLM | 81.2769786 XLM | 0.123036 | 344.1 | 6111184 | 100 | 1 | [8e1407d6…](https://stellar.expert/explorer/testnet/tx/8e1407d6df0b14c2b3906cdf625704ef8443d5c8ffbcbed5f458e58bf4581e72) |
| 23 | `CCEXQMZIGM…` | submitted | 10.0 USDC | 80.2090262 XLM | 80.6120867 XLM | 0.124051 | 429.4 | 6111192 | 140 | 1 | [16312aad…](https://stellar.expert/explorer/testnet/tx/16312aad8b65c0ad7d7808f49f0151661a11e616fb9c840f8babdcd484c58d9e) |
| 24 | `CAKAEVTWNA…` | skipped |  |  |  |  |  |  |  | 1 | pool price is outside the vault's oracle band |
| 25 | `CBCJAN2ABW…` | skipped |  |  |  |  |  |  |  | 1 | pool price is outside the vault's oracle band |
| 26 | `CDOX5MZBNX…` | skipped |  |  |  |  |  |  |  | 1 | pool price is outside the vault's oracle band |
| 27 | `CA6RJNBHJ5…` | skipped |  |  |  |  |  |  |  | 1 | pool price is outside the vault's oracle band |
| 28 | `CCNZS43F4L…` | skipped |  |  |  |  |  |  |  | 1 | pool price is outside the vault's oracle band |
| 29 | `CDJQZJR7ZV…` | skipped |  |  |  |  |  |  |  | 1 | pool price is outside the vault's oracle band |
| 30 | `CCMTWBCZXG…` | submitted | 10.0 USDC | 81.878411 XLM | 82.2898604 XLM | 0.121522 | 216.8 | 6111175 | 55 | 1 | [241c1db2…](https://stellar.expert/explorer/testnet/tx/241c1db23e9d754aa3652660736e921f5026cb193d6e451325339c0ad324c8d9) |
| 31 | `CCWBGTNZ4S…` | submitted | 10.0 USDC | 80.5387901 XLM | 80.9435077 XLM | 0.123543 | 386.7 | 6111188 | 120 | 1 | [34cb242f…](https://stellar.expert/explorer/testnet/tx/34cb242f1af4d57822d228c53feda4ba31793b9f39d9da1c1218a1b654cd0b06) |
| 32 | `CDAIKNG6G5…` | skipped |  |  |  |  |  |  |  | 1 | pool price is outside the vault's oracle band |
| 33 | `CCD5Y6QNVN…` | skipped |  |  |  |  |  |  |  | 1 | pool price is outside the vault's oracle band |
| 34 | `CC6ROEF3LP…` | skipped |  |  |  |  |  |  |  | 1 | pool price is outside the vault's oracle band |
| 35 | `CDMCDWOBCM…` | skipped |  |  |  |  |  |  |  | 1 | pool price is outside the vault's oracle band |
| 36 | `CA3BYAUDPX…` | skipped |  |  |  |  |  |  |  | 1 | pool price is outside the vault's oracle band |
| 37 | `CBSRCVRPMB…` | skipped |  |  |  |  |  |  |  | 1 | pool price is outside the vault's oracle band |
| 38 | `CAE4I6FT25…` | skipped |  |  |  |  |  |  |  | 1 | pool price is outside the vault's oracle band |
| 39 | `CDF63O6FU6…` | skipped |  |  |  |  |  |  |  | 1 | pool price is outside the vault's oracle band |
| 40 | `CD6BNB475J…` | submitted | 10.0 USDC | 81.7091367 XLM | 82.1197354 XLM | 0.121773 | 238.0 | 6111177 | 65 | 1 | [4c00f7fd…](https://stellar.expert/explorer/testnet/tx/4c00f7fd3bcb3b5d7095198ceb5e368d3b7e51181ce59b36135b9300cafc5df5) |
| 41 | `CCK7WGSECE…` | submitted | 10.0 USDC | 80.7044359 XLM | 81.1099859 XLM | 0.123289 | 365.4 | 6111186 | 110 | 1 | [9453dd77…](https://stellar.expert/explorer/testnet/tx/9453dd774e951bb750e12593084a4807d49899ddb65cece1c7fda464b834ced8) |
| 42 | `CAGJYQKWXE…` | submitted | 10.0 USDC | 79.8812851 XLM | 80.2826986 XLM | 0.124560 | 472.2 | 6111196 | 160 | 1 | [4f6d64aa…](https://stellar.expert/explorer/testnet/tx/4f6d64aa659f4fc4245543ecedb0ac2ca6618a613fb1edfc53f7ee16fee62758) |
| 43 | `CDTIR656TT…` | skipped |  |  |  |  |  |  |  | 1 | pool price is outside the vault's oracle band |
| 44 | `CCJQRGQV2H…` | skipped |  |  |  |  |  |  |  | 1 | pool price is outside the vault's oracle band |
| 45 | `CDXOR37ZRY…` | skipped |  |  |  |  |  |  |  | 1 | pool price is outside the vault's oracle band |
| 46 | `CBKPAGKCMT…` | skipped |  |  |  |  |  |  |  | 1 | pool price is outside the vault's oracle band |
| 47 | `CAOKK43Y3E…` | skipped |  |  |  |  |  |  |  | 1 | pool price is outside the vault's oracle band |
| 48 | `CCIBGLVB6P…` | skipped |  |  |  |  |  |  |  | 1 | pool price is outside the vault's oracle band |
| 49 | `CC7W7NXQRS…` | skipped |  |  |  |  |  |  |  | 1 | pool price is outside the vault's oracle band |

## close signal `83f52aa887ee3032…`

| Metric | Value |
| --- | --- |
| Size | 10000 bps |
| Job | done |
| Commit | ledger 6111211, [cf8e9d50…](https://stellar.expert/explorer/testnet/tx/cf8e9d50eb1caacebbfc999c047929f8f146b7967f8d86792136e0fefa610c9d) |
| Vaults | 50 in the fleet, 50 results in the job |
| Submitted / skipped / failed / missing | 0 / 50 / 0 / 0 |
| Skip reasons | 32× vault holds none of the asset to sell; 18× pool price is further from the oracle than the enclave allows |
| Fail reasons | none |
| Commit to first fill |  |
| Commit to last fill |  |
| Ledgers spanned by fills |  |
| Wall time, commit to job end | 73 s |
| Total in | 0 |
| Total out | 0 |
| Average fill price |  |
| Fill price range |  |
| Cost vs oracle, median / worst |  |
| Market before | 9710.9876351 USDC / 78669.2405166 XLM; pool 0.123441, oracle 0.118943 USDC/XLM (pool 378 bps off); ledger 6111209 |
| Market after | 9710.9876351 USDC / 78669.2405166 XLM; pool 0.123441, oracle 0.118797 USDC/XLM (pool 391 bps off); ledger 6111224 |

### Per vault (close)

| # | Vault | Status | In | Min out | Out | Price | Cost bps | Ledger | +s | Tries | Tx or reason |
| ---: | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 0 | `CBCVNXUMFA…` | skipped |  |  |  |  |  |  |  | 1 | pool price is further from the oracle than the enclave allows |
| 1 | `CDWUPWZE3V…` | skipped |  |  |  |  |  |  |  | 1 | pool price is further from the oracle than the enclave allows |
| 2 | `CBDY7L3ZVZ…` | skipped |  |  |  |  |  |  |  | 1 | pool price is further from the oracle than the enclave allows |
| 3 | `CDMGSTBPKF…` | skipped |  |  |  |  |  |  |  | 1 | pool price is further from the oracle than the enclave allows |
| 4 | `CB4KOTC5FG…` | skipped |  |  |  |  |  |  |  | 1 | pool price is further from the oracle than the enclave allows |
| 5 | `CAGYIRVRFK…` | skipped |  |  |  |  |  |  |  | 1 | pool price is further from the oracle than the enclave allows |
| 6 | `CC6HC4YQDB…` | skipped |  |  |  |  |  |  |  | 1 | vault holds none of the asset to sell |
| 7 | `CAIRK2TQ7G…` | skipped |  |  |  |  |  |  |  | 1 | vault holds none of the asset to sell |
| 8 | `CBFTDDFJYA…` | skipped |  |  |  |  |  |  |  | 1 | vault holds none of the asset to sell |
| 9 | `CCFT4XIP3O…` | skipped |  |  |  |  |  |  |  | 1 | vault holds none of the asset to sell |
| 10 | `CBFKH724II…` | skipped |  |  |  |  |  |  |  | 1 | pool price is further from the oracle than the enclave allows |
| 11 | `CB54RDR7OA…` | skipped |  |  |  |  |  |  |  | 1 | pool price is further from the oracle than the enclave allows |
| 12 | `CCSP4XT6XO…` | skipped |  |  |  |  |  |  |  | 1 | pool price is further from the oracle than the enclave allows |
| 13 | `CC6BTC55AL…` | skipped |  |  |  |  |  |  |  | 1 | vault holds none of the asset to sell |
| 14 | `CC6SOEDGNL…` | skipped |  |  |  |  |  |  |  | 1 | vault holds none of the asset to sell |
| 15 | `CB7AG5QY4B…` | skipped |  |  |  |  |  |  |  | 1 | vault holds none of the asset to sell |
| 16 | `CDH6AXQU3L…` | skipped |  |  |  |  |  |  |  | 1 | vault holds none of the asset to sell |
| 17 | `CCSZYKZY5D…` | skipped |  |  |  |  |  |  |  | 1 | vault holds none of the asset to sell |
| 18 | `CD42PQEJEW…` | skipped |  |  |  |  |  |  |  | 1 | vault holds none of the asset to sell |
| 19 | `CBOHPP55K3…` | skipped |  |  |  |  |  |  |  | 1 | vault holds none of the asset to sell |
| 20 | `CDN64WW6YQ…` | skipped |  |  |  |  |  |  |  | 1 | pool price is further from the oracle than the enclave allows |
| 21 | `CBB4XDA27G…` | skipped |  |  |  |  |  |  |  | 1 | pool price is further from the oracle than the enclave allows |
| 22 | `CB6QIBH7CW…` | skipped |  |  |  |  |  |  |  | 1 | pool price is further from the oracle than the enclave allows |
| 23 | `CCEXQMZIGM…` | skipped |  |  |  |  |  |  |  | 1 | pool price is further from the oracle than the enclave allows |
| 24 | `CAKAEVTWNA…` | skipped |  |  |  |  |  |  |  | 1 | vault holds none of the asset to sell |
| 25 | `CBCJAN2ABW…` | skipped |  |  |  |  |  |  |  | 1 | vault holds none of the asset to sell |
| 26 | `CDOX5MZBNX…` | skipped |  |  |  |  |  |  |  | 1 | vault holds none of the asset to sell |
| 27 | `CA6RJNBHJ5…` | skipped |  |  |  |  |  |  |  | 1 | vault holds none of the asset to sell |
| 28 | `CCNZS43F4L…` | skipped |  |  |  |  |  |  |  | 1 | vault holds none of the asset to sell |
| 29 | `CDJQZJR7ZV…` | skipped |  |  |  |  |  |  |  | 1 | vault holds none of the asset to sell |
| 30 | `CCMTWBCZXG…` | skipped |  |  |  |  |  |  |  | 1 | pool price is further from the oracle than the enclave allows |
| 31 | `CCWBGTNZ4S…` | skipped |  |  |  |  |  |  |  | 1 | pool price is further from the oracle than the enclave allows |
| 32 | `CDAIKNG6G5…` | skipped |  |  |  |  |  |  |  | 1 | vault holds none of the asset to sell |
| 33 | `CCD5Y6QNVN…` | skipped |  |  |  |  |  |  |  | 1 | vault holds none of the asset to sell |
| 34 | `CC6ROEF3LP…` | skipped |  |  |  |  |  |  |  | 1 | vault holds none of the asset to sell |
| 35 | `CDMCDWOBCM…` | skipped |  |  |  |  |  |  |  | 1 | vault holds none of the asset to sell |
| 36 | `CA3BYAUDPX…` | skipped |  |  |  |  |  |  |  | 1 | vault holds none of the asset to sell |
| 37 | `CBSRCVRPMB…` | skipped |  |  |  |  |  |  |  | 1 | vault holds none of the asset to sell |
| 38 | `CAE4I6FT25…` | skipped |  |  |  |  |  |  |  | 1 | vault holds none of the asset to sell |
| 39 | `CDF63O6FU6…` | skipped |  |  |  |  |  |  |  | 1 | vault holds none of the asset to sell |
| 40 | `CD6BNB475J…` | skipped |  |  |  |  |  |  |  | 1 | pool price is further from the oracle than the enclave allows |
| 41 | `CCK7WGSECE…` | skipped |  |  |  |  |  |  |  | 1 | pool price is further from the oracle than the enclave allows |
| 42 | `CAGJYQKWXE…` | skipped |  |  |  |  |  |  |  | 1 | pool price is further from the oracle than the enclave allows |
| 43 | `CDTIR656TT…` | skipped |  |  |  |  |  |  |  | 1 | vault holds none of the asset to sell |
| 44 | `CCJQRGQV2H…` | skipped |  |  |  |  |  |  |  | 1 | vault holds none of the asset to sell |
| 45 | `CDXOR37ZRY…` | skipped |  |  |  |  |  |  |  | 1 | vault holds none of the asset to sell |
| 46 | `CBKPAGKCMT…` | skipped |  |  |  |  |  |  |  | 1 | vault holds none of the asset to sell |
| 47 | `CAOKK43Y3E…` | skipped |  |  |  |  |  |  |  | 1 | vault holds none of the asset to sell |
| 48 | `CCIBGLVB6P…` | skipped |  |  |  |  |  |  |  | 1 | vault holds none of the asset to sell |
| 49 | `CC7W7NXQRS…` | skipped |  |  |  |  |  |  |  | 1 | vault holds none of the asset to sell |

