# Run 4: fair allocation, five channel accounts (entry)

Started 2026-12-06T19:21:23.673Z, finished 2026-12-06T19:22:36.722Z. testnet, factory `CCKUVEBZVESWSLUD2DSOOLS5FGBASH6IJLWTV3LUFZLHYFLKSNBQZ7OY`, pool `CDVB6O3WX24AAZ77SQRN52ABU4ECB66N36FG5BFVPTV54DPG3V6MOTOD`. 50 vaults, leader `GB4WD4GAGH2IX2MZI5MSTTI4AU5UPOMRZDTMWKYJMQ4LLY7LCHP6EEXD`, relayer `GAYYIQZWRTQEP4XMPRSVKSXXRI3ANCXDWOA4BX6YF2HG5H3M5TTQ2VDS` with 5 channel accounts, code 2ddfdba+dirty.

Prices are USDC per XLM. Cost is the fill against the Reflector price read just before the commit, in bps: positive means worse for the vault (paid more on a buy, received less on a sell). Times are ledger close times, counted from the commit transaction's ledger.

## entry signal `c9fe0c9d5bd2bbb2…`

| Metric | Value |
| --- | --- |
| Size | 5000 bps |
| Job | done |
| Commit | ledger 6112248, [e552c499…](https://stellar.expert/explorer/testnet/tx/e552c499d905b50dbc6b08d4410e205ef889e34458f91908721b34e3997af659) |
| Vaults | 50 in the fleet, 50 results in the job |
| Submitted / skipped / failed / missing | 50 / 0 / 0 / 0 |
| Plan | budget 149.3255509 on CDVB6O3W…; skipped by the plan: none; shuffled order, at most 5 swaps in flight |
| Skip reasons | none |
| Fail reasons | none |
| Commit to first fill | 15 s (ledger 6112251) |
| Commit to last fill | 60 s (ledger 6112260) |
| Ledgers spanned by fills | 10 |
| Wall time, commit to job end | 69 s |
| Total in | 149.3255487 USDC |
| Total out | 1234.4038563 XLM |
| Average fill price | 0.120970 |
| Fill price range | 0.119151 to 0.122827 |
| Cost vs oracle, median / worst | 260.5 / 417.0 bps |
| Market before | 9493.3329553 USDC / 80507.0434253 XLM; pool 0.117919, oracle 0.117910 USDC/XLM (pool 1 bps off); ledger 6112247 |
| Market after | 9641.9118763 USDC / 79272.639569 XLM; pool 0.121630, oracle 0.117910 USDC/XLM (pool 315 bps off); ledger 6112260 |

### Per vault (entry)

| # | Vault | Status | Order | In | Min out | Out | Price | Cost bps | Ledger | +s | Tries | Channel | Tx or reason |
| ---: | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |
| 0 | `CBCVNXUMFA…` | submitted | 23 | 2.4525749 USDC | 20.2248662 XLM | 20.2782089 XLM | 0.120946 | 257.5 | 6112255 | 35 | 1 | `GCGA2IDK…` | [4822a15d…](https://stellar.expert/explorer/testnet/tx/4822a15d6642654dfa3f3cb2525a54d2f213f406ca05a94dcc13bf275e34c085) |
| 1 | `CDWUPWZE3V…` | submitted | 31 | 2.4612719 USDC | 20.1762097 XLM | 20.2396959 XLM | 0.121606 | 313.5 | 6112257 | 45 | 1 | `GC62NYOS…` | [78474c30…](https://stellar.expert/explorer/testnet/tx/78474c304e048775c378b9b6ca8d0610dcb8b7a8e4809b8a2a47801cc5172659) |
| 2 | `CBDY7L3ZVZ…` | submitted | 47 | 2.4583586 USDC | 19.9583009 XLM | 20.014778 XLM | 0.122827 | 417.0 | 6112260 | 60 | 1 | `GAY37DGF…` | [7fe54f72…](https://stellar.expert/explorer/testnet/tx/7fe54f72f9359bf7f07377ba99bc90632d097ce46b62d29311904f22364e94ca) |
| 3 | `CDMGSTBPKF…` | submitted | 34 | 2.4612318 USDC | 20.175881 XLM | 20.2772674 XLM | 0.121379 | 294.2 | 6112257 | 45 | 1 | `GDEWY34N…` | [6e8da2b1…](https://stellar.expert/explorer/testnet/tx/6e8da2b112cdfe492ed67b6038b77d450bb27b334586000d3676b5d476cf6e51) |
| 4 | `CB4KOTC5FG…` | submitted | 46 | 2.4431983 USDC | 19.8352521 XLM | 19.9013912 XLM | 0.122765 | 411.7 | 6112260 | 60 | 1 | `GDEWY34N…` | [e374617a…](https://stellar.expert/explorer/testnet/tx/e374617a19e6255e9648d6fc2f05416bcf610f1eced08d7be62ad5b3a4d9c7cb) |
| 5 | `CAGYIRVRFK…` | submitted | 36 | 2.4296048 USDC | 19.8558153 XLM | 19.9555933 XLM | 0.121751 | 325.7 | 6112258 | 50 | 1 | `GDEWY34N…` | [fa1367a5…](https://stellar.expert/explorer/testnet/tx/fa1367a5716474bb7b1f03bb195803b8c724545454e7681d60f5041ea207415f) |
| 6 | `CC6HC4YQDB…` | submitted | 27 | 3.2920381 USDC | 27.0667776 XLM | 27.2027916 XLM | 0.121018 | 263.6 | 6112256 | 40 | 1 | `GC62NYOS…` | [a2f074a3…](https://stellar.expert/explorer/testnet/tx/a2f074a31aa04b13635c959ece7e52e5beb77c377d93770527e5fa21020cd35f) |
| 7 | `CAIRK2TQ7G…` | submitted | 22 | 3.2870028 USDC | 27.1035333 XLM | 27.2121058 XLM | 0.120792 | 244.4 | 6112255 | 35 | 1 | `GC62NYOS…` | [7a4e70b6…](https://stellar.expert/explorer/testnet/tx/7a4e70b6cd51941fcbd999811b7a6a1f9cf822baad329e7e110441eed2724162) |
| 8 | `CBFTDDFJYA…` | submitted | 1 | 3.2919344 USDC | 27.4900505 XLM | 27.6091873 XLM | 0.119233 | 112.2 | 6112251 | 15 | 1 | `GC62NYOS…` | [9978fe76…](https://stellar.expert/explorer/testnet/tx/9978fe761a6c34e0dc5b4705519b01ead433f6c1d5b5ea89062cc7b2bf271f16) |
| 9 | `CCFT4XIP3O…` | submitted | 44 | 3.282321 USDC | 26.7359645 XLM | 26.8520699 XLM | 0.122237 | 367.0 | 6112259 | 55 | 1 | `GCGA2IDK…` | [d21b14ee…](https://stellar.expert/explorer/testnet/tx/d21b14eea3b00e089ab727ab954424e4869ff12ebeaca04662c2d847c0f4ddc1) |
| 10 | `CBFKH724II…` | submitted | 0 | 2.4522916 USDC | 20.4802137 XLM | 20.5407396 XLM | 0.119387 | 125.2 | 6112251 | 15 | 1 | `GAY37DGF…` | [6162f06f…](https://stellar.expert/explorer/testnet/tx/6162f06f619675b23d2575dda7b3adfbce65bb70732285347c9cdcec7d941eb1) |
| 11 | `CB54RDR7OA…` | submitted | 21 | 2.4541038 USDC | 20.2374707 XLM | 20.3391666 XLM | 0.120659 | 233.1 | 6112255 | 35 | 1 | `GDEWY34N…` | [e000aa7f…](https://stellar.expert/explorer/testnet/tx/e000aa7f6b8e0099a29a80b7151ab331964797ef9e0d7989890bc696b1dfb6c3) |
| 12 | `CCSP4XT6XO…` | submitted | 49 | 2.4360368 USDC | 19.7771255 XLM | 19.8630328 XLM | 0.122642 | 401.3 | 6112260 | 60 | 1 | `GCGA2IDK…` | [5f0df8de…](https://stellar.expert/explorer/testnet/tx/5f0df8de47287ef7d52f80f40a33cca6c7e033e0fae91968363e4c0d1ee9c338) |
| 13 | `CC6BTC55AL…` | submitted | 38 | 3.2863616 USDC | 26.8552415 XLM | 26.9766366 XLM | 0.121823 | 331.8 | 6112258 | 50 | 1 | `GC62NYOS…` | [1cae4d87…](https://stellar.expert/explorer/testnet/tx/1cae4d87e011fa64d1f7499bc21cd30e06dd3420feef46a3653facd0aa159924) |
| 14 | `CC6SOEDGNL…` | submitted | 5 | 3.2883434 USDC | 27.3707012 XLM | 27.4471415 XLM | 0.119806 | 160.8 | 6112252 | 20 | 1 | `GCGA2IDK…` | [57ff985f…](https://stellar.expert/explorer/testnet/tx/57ff985f4a540bdf9c39d22d81f7ef7d7072b5ef6785d5383f2be3a91e2b9413) |
| 15 | `CB7AG5QY4B…` | submitted | 15 | 3.2914962 USDC | 27.2288539 XLM | 27.3469365 XLM | 0.120361 | 207.8 | 6112254 | 30 | 1 | `GCGA2IDK…` | [870548ce…](https://stellar.expert/explorer/testnet/tx/870548ce91ba3005be035d0ac3a0bc3300e384fdf9eac0e3b7e870ac5db5b501) |
| 16 | `CDH6AXQU3L…` | submitted | 13 | 3.2873581 USDC | 27.2830184 XLM | 27.3687199 XLM | 0.120114 | 186.9 | 6112253 | 25 | 1 | `GCGA2IDK…` | [88538942…](https://stellar.expert/explorer/testnet/tx/88538942c83c1f6049d644021f6a14221edf1cd283f3f64b66b1374fffc07d8b) |
| 17 | `CCSZYKZY5D…` | submitted | 17 | 3.2904293 USDC | 27.2200314 XLM | 27.286767 XLM | 0.120587 | 227.0 | 6112254 | 30 | 1 | `GDMP7MWD…` | [a0d0e838…](https://stellar.expert/explorer/testnet/tx/a0d0e8386ba6c9ae935f3fa1486a65c3f1a965c1bc8729076d9f66bbe49e6814) |
| 18 | `CD42PQEJEW…` | submitted | 35 | 3.2928946 USDC | 26.9086095 XLM | 26.9935277 XLM | 0.121988 | 345.9 | 6112258 | 50 | 1 | `GAY37DGF…` | [f9e72556…](https://stellar.expert/explorer/testnet/tx/f9e72556c85959869497d85adae435c1920a58ee5193715787ec0e411b4832ba) |
| 19 | `CBOHPP55K3…` | submitted | 26 | 3.2883715 USDC | 27.0366409 XLM | 27.1401845 XLM | 0.121162 | 275.8 | 6112256 | 40 | 1 | `GDMP7MWD…` | [6636235b…](https://stellar.expert/explorer/testnet/tx/6636235bc5f40f52ec928ba9856aa495822e331f1556943914576cb961a1cfe5) |
| 20 | `CDN64WW6YQ…` | submitted | 8 | 2.4694495 USDC | 20.5563466 XLM | 20.6385517 XLM | 0.119652 | 147.7 | 6112252 | 20 | 1 | `GDEWY34N…` | [4b3feb5a…](https://stellar.expert/explorer/testnet/tx/4b3feb5a3d030794eedcf7710a8b793f2abf95d3cb81f60cf5c5592506beaffc) |
| 21 | `CBB4XDA27G…` | submitted | 28 | 2.4514613 USDC | 20.157399 XLM | 20.207051 XLM | 0.121317 | 288.9 | 6112256 | 40 | 1 | `GAY37DGF…` | [dd48b241…](https://stellar.expert/explorer/testnet/tx/dd48b241514f9461a82dd833c9ef7cfdd4864ed07f55ff5755e108e8a8b1925d) |
| 22 | `CB6QIBH7CW…` | submitted | 7 | 2.4334798 USDC | 20.2570013 XLM | 20.3483381 XLM | 0.119591 | 142.6 | 6112252 | 20 | 1 | `GAY37DGF…` | [7ab10c31…](https://stellar.expert/explorer/testnet/tx/7ab10c31c4b0894fe6a98e9f0304e73c0dffedf762cd62371df28b57b1b2089c) |
| 23 | `CCEXQMZIGM…` | submitted | 14 | 2.4261463 USDC | 20.1373006 XLM | 20.2384931 XLM | 0.119878 | 166.9 | 6112253 | 25 | 1 | `GDMP7MWD…` | [e64197b7…](https://stellar.expert/explorer/testnet/tx/e64197b7d93c1c02461b7aece770451853933bb746bb307759a765022c2555cf) |
| 24 | `CAKAEVTWNA…` | submitted | 16 | 3.2811897 USDC | 27.1436229 XLM | 27.2426812 XLM | 0.120443 | 214.8 | 6112254 | 30 | 1 | `GAY37DGF…` | [bb1335c7…](https://stellar.expert/explorer/testnet/tx/bb1335c774b397786739daaf0f9f21dbb13bcaeb911989c1561619c9b310451d) |
| 25 | `CBCJAN2ABW…` | submitted | 43 | 3.2894062 USDC | 26.7936575 XLM | 26.8917923 XLM | 0.122320 | 374.0 | 6112259 | 55 | 1 | `GC62NYOS…` | [5fef291d…](https://stellar.expert/explorer/testnet/tx/5fef291ded76aa7b2f9bbea249993c2a224502268fd81724bd0d00fb6064c52e) |
| 26 | `CDOX5MZBNX…` | submitted | 40 | 3.294413 USDC | 26.834426 XLM | 26.8961995 XLM | 0.122486 | 388.1 | 6112259 | 55 | 1 | `GDEWY34N…` | [60fa08c2…](https://stellar.expert/explorer/testnet/tx/60fa08c2d438890ffc53a0eb8808ba734bc0f4ca9ca34e67a5f1a22f6c238a38) |
| 27 | `CA6RJNBHJ5…` | submitted | 33 | 3.2918769 USDC | 26.9827574 XLM | 27.0861102 XLM | 0.121534 | 307.3 | 6112257 | 45 | 1 | `GDMP7MWD…` | [f75c376e…](https://stellar.expert/explorer/testnet/tx/f75c376e96e2b732162fa8307ad84d2bde32f8d57d63132987219375311bb2bc) |
| 28 | `CCNZS43F4L…` | submitted | 20 | 3.2833205 USDC | 27.0731804 XLM | 27.1630899 XLM | 0.120874 | 251.4 | 6112255 | 35 | 1 | `GDMP7MWD…` | [030273d7…](https://stellar.expert/explorer/testnet/tx/030273d7baf79932d5fa19ee942ff84fe40b21efbdf618d099a874788f1a1c43) |
| 29 | `CDJQZJR7ZV…` | submitted | 29 | 3.2843846 USDC | 27.0038724 XLM | 27.0888205 XLM | 0.121245 | 282.8 | 6112256 | 40 | 1 | `GCGA2IDK…` | [c73332d4…](https://stellar.expert/explorer/testnet/tx/c73332d47173bc77cf1b3819688b8bb12dc2c94d432b9b30091028c4b887456d) |
| 30 | `CCMTWBCZXG…` | submitted | 6 | 2.4617978 USDC | 20.492668 XLM | 20.5956463 XLM | 0.119530 | 137.4 | 6112252 | 20 | 1 | `GDMP7MWD…` | [873b75e9…](https://stellar.expert/explorer/testnet/tx/873b75e9cf561dc08b75981b1ddda748e9fe378682f47e08bc208d4cf8f07915) |
| 31 | `CCWBGTNZ4S…` | submitted | 24 | 2.4317238 USDC | 20.0529633 XLM | 20.143461 XLM | 0.120720 | 238.3 | 6112255 | 35 | 1 | `GAY37DGF…` | [0fa997c9…](https://stellar.expert/explorer/testnet/tx/0fa997c9752ce8e25feb1df2c307c1254f619d311c5542082df6de564dbe347a) |
| 32 | `CDAIKNG6G5…` | submitted | 11 | 3.2927408 USDC | 27.3276754 XLM | 27.4323218 XLM | 0.120031 | 179.9 | 6112253 | 25 | 1 | `GDEWY34N…` | [5b7b05bd…](https://stellar.expert/explorer/testnet/tx/5b7b05bd6c7a8f741eda7d08f0580c9e1e23ba9fed029b52df5d757b9bfa539d) |
| 33 | `CCD5Y6QNVN…` | submitted | 2 | 3.2879508 USDC | 27.4567956 XLM | 27.5238442 XLM | 0.119458 | 131.3 | 6112251 | 15 | 1 | `GCGA2IDK…` | [1707d4f9…](https://stellar.expert/explorer/testnet/tx/1707d4f99d59a9ee620c22627439839c811336f8af3a8acabe91c8ab05ff8928) |
| 34 | `CC6ROEF3LP…` | submitted | 45 | 3.2907224 USDC | 26.7135999 XLM | 26.8478391 XLM | 0.122569 | 395.1 | 6112260 | 60 | 1 | `GDMP7MWD…` | [4ec89768…](https://stellar.expert/explorer/testnet/tx/4ec89768a8e5bb01a9bb1256ef5aafb84a6a663f7c2136a2ab2ca6f8cc462a65) |
| 35 | `CDMCDWOBCM…` | submitted | 4 | 3.2819803 USDC | 27.4069546 XLM | 27.5068042 XLM | 0.119315 | 119.2 | 6112251 | 15 | 1 | `GDMP7MWD…` | [82b66861…](https://stellar.expert/explorer/testnet/tx/82b668618561a935f3128bc2fe87aec147ffe4107465104becdf27a3757bdab9) |
| 36 | `CA3BYAUDPX…` | submitted | 10 | 3.2876258 USDC | 27.2852391 XLM | 27.3522223 XLM | 0.120196 | 193.8 | 6112253 | 25 | 1 | `GAY37DGF…` | [052cdc1e…](https://stellar.expert/explorer/testnet/tx/052cdc1ecfa9de4881353582ca43080e36eadf48eb4688d4c7ea32ecec22e477) |
| 37 | `CBSRCVRPMB…` | submitted | 9 | 3.2951693 USDC | 27.427498 XLM | 27.5230017 XLM | 0.119724 | 153.8 | 6112252 | 20 | 1 | `GC62NYOS…` | [d4638791…](https://stellar.expert/explorer/testnet/tx/d46387919552eb49429bb5de468b765f1fdd7d12b1ee618b019dc727dc271be4) |
| 38 | `CAE4I6FT25…` | submitted | 3 | 3.2919643 USDC | 27.4903001 XLM | 27.6284424 XLM | 0.119151 | 105.3 | 6112251 | 15 | 1 | `GDEWY34N…` | [8b208142…](https://stellar.expert/explorer/testnet/tx/8b208142b75688943739c7d539b275bcc9bc9acc7c1269d79b6fd44d91fa43ae) |
| 39 | `CDF63O6FU6…` | submitted | 42 | 3.2905829 USDC | 26.8032387 XLM | 26.9379284 XLM | 0.122154 | 359.9 | 6112259 | 55 | 1 | `GAY37DGF…` | [6e91ec56…](https://stellar.expert/explorer/testnet/tx/6e91ec5626c1ec7031003d68c894c9e04f33fd70cdd00613718df41cfbb2dd6d) |
| 40 | `CD6BNB475J…` | submitted | 19 | 2.4630941 USDC | 20.377661 XLM | 20.4380792 XLM | 0.120515 | 220.9 | 6112254 | 30 | 1 | `GDEWY34N…` | [382b771a…](https://stellar.expert/explorer/testnet/tx/382b771a416ef208c030e7b2cb875f6000fbe1c5e6d4021440fa50d4d28079d5) |
| 41 | `CCK7WGSECE…` | submitted | 25 | 2.4469199 USDC | 20.120067 XLM | 20.2073707 XLM | 0.121090 | 269.7 | 6112256 | 40 | 1 | `GDEWY34N…` | [d4351787…](https://stellar.expert/explorer/testnet/tx/d4351787a01656c2a820fc7f2732c58de3e6658ec5f4e574ea2847be1ba82e85) |
| 42 | `CAGJYQKWXE…` | submitted | 48 | 2.4449351 USDC | 19.8493487 XLM | 19.9255666 XLM | 0.122703 | 406.5 | 6112260 | 60 | 1 | `GC62NYOS…` | [57fe1704…](https://stellar.expert/explorer/testnet/tx/57fe1704cca1670ffd18bf7599e71632652495245fb7d48df72629b40e82c56e) |
| 43 | `CDTIR656TT…` | submitted | 32 | 3.2910775 USDC | 26.9762072 XLM | 27.0473156 XLM | 0.121679 | 319.6 | 6112257 | 45 | 1 | `GCGA2IDK…` | [1ba9bd2d…](https://stellar.expert/explorer/testnet/tx/1ba9bd2dbe0808ee992227e4dfca2eadf1bb4dc7d4c36346acae2b992a35018f) |
| 44 | `CCJQRGQV2H…` | submitted | 37 | 3.2909859 USDC | 26.8930175 XLM | 26.9595419 XLM | 0.122071 | 352.9 | 6112258 | 50 | 1 | `GDMP7MWD…` | [291fb138…](https://stellar.expert/explorer/testnet/tx/291fb13868f9abed730734a5b879f16397688bf6da6aecc28a603c460681de09) |
| 45 | `CDXOR37ZRY…` | submitted | 12 | 3.2879728 USDC | 27.2881177 XLM | 27.411382 XLM | 0.119949 | 172.9 | 6112253 | 25 | 1 | `GC62NYOS…` | [0c15b944…](https://stellar.expert/explorer/testnet/tx/0c15b944670d918d04f96a2937ba72aa3814b04b00cc9a76a3bcbff4af51c8bd) |
| 46 | `CBKPAGKCMT…` | submitted | 18 | 3.2938671 USDC | 27.2484606 XLM | 27.3853876 XLM | 0.120278 | 200.8 | 6112254 | 30 | 1 | `GC62NYOS…` | [ea533dce…](https://stellar.expert/explorer/testnet/tx/ea533dceb151f8bc8332646e5201e452f378e4648d1d814a18535ce231437ac7) |
| 47 | `CAOKK43Y3E…` | submitted | 41 | 3.2876039 USDC | 26.7789817 XLM | 26.8588309 XLM | 0.122403 | 381.0 | 6112259 | 55 | 1 | `GDMP7MWD…` | [6ac7df1d…](https://stellar.expert/explorer/testnet/tx/6ac7df1d65e806524178eb8d5dd5265fb78d5242f25a06511c0512e6e48f008d) |
| 48 | `CCIBGLVB6P…` | submitted | 39 | 3.2907212 USDC | 26.8908548 XLM | 26.9940667 XLM | 0.121905 | 338.8 | 6112258 | 50 | 1 | `GCGA2IDK…` | [ab1ee0f1…](https://stellar.expert/explorer/testnet/tx/ab1ee0f13fc97081ebb7d460e041ba9df0a63b49a1dcd097c04459637eb198cc) |
| 49 | `CC7W7NXQRS…` | submitted | 30 | 3.2837617 USDC | 26.9162612 XLM | 27.0377342 XLM | 0.121451 | 300.3 | 6112257 | 45 | 2 | `GAY37DGF…` | [50634deb…](https://stellar.expert/explorer/testnet/tx/50634debd9d64a8a4c40e1b675e69e9afb47cc74c974a7ce4220818b060893f1) |

