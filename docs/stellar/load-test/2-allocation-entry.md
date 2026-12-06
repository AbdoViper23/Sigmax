# Run 2: fair allocation, sequential submission (entry, and a close the enclave refused)

Started 2026-12-06T19:07:18.606Z, finished 2026-12-06T19:12:18.933Z. testnet, factory `CCKUVEBZVESWSLUD2DSOOLS5FGBASH6IJLWTV3LUFZLHYFLKSNBQZ7OY`, pool `CDVB6O3WX24AAZ77SQRN52ABU4ECB66N36FG5BFVPTV54DPG3V6MOTOD`. 50 vaults, leader `GB4WD4GAGH2IX2MZI5MSTTI4AU5UPOMRZDTMWKYJMQ4LLY7LCHP6EEXD`, relayer `GAYYIQZWRTQEP4XMPRSVKSXXRI3ANCXDWOA4BX6YF2HG5H3M5TTQ2VDS`, code 2ddfdba+dirty.

Prices are USDC per XLM. Cost is the fill against the Reflector price read just before the commit, in bps: positive means worse for the vault (paid more on a buy, received less on a sell). Times are ledger close times, counted from the commit transaction's ledger.

## entry signal `c89a8b311effd502…`

| Metric | Value |
| --- | --- |
| Size | 5000 bps |
| Job | done |
| Commit | ledger 6112079, [e9544c5e…](https://stellar.expert/explorer/testnet/tx/e9544c5e71cb78e30f2380e9f8fd94f7680c623c512e38d65f33d5bfdbb61e4e) |
| Vaults | 50 in the fleet, 50 results in the job |
| Submitted / skipped / failed / missing | 50 / 0 / 0 / 0 |
| Plan | budget 150.3760365 on CDVB6O3W…; skipped by the plan: none; shuffled order, at most 1 swap in flight |
| Skip reasons | none |
| Fail reasons | none |
| Commit to first fill | 20 s (ledger 6112083) |
| Commit to last fill | 265 s (ledger 6112132) |
| Ledgers spanned by fills | 50 |
| Wall time, commit to job end | 272 s |
| Total in | 150.3760362 USDC |
| Total out | 1240.0984186 XLM |
| Average fill price | 0.121261 |
| Fill price range | 0.119432 to 0.123119 |
| Cost vs oracle, median / worst | 262.1 / 415.7 bps |
| Market before | 9502.8267344 USDC / 80401.2058351 XLM; pool 0.118193, oracle 0.118205 USDC/XLM (pool -1 bps off); ledger 6112078 |
| Market after | 9652.4508912 USDC / 79161.1074165 XLM; pool 0.121934, oracle 0.117967 USDC/XLM (pool 336 bps off); ledger 6112132 |

### Per vault (entry)

| # | Vault | Status | Order | In | Min out | Out | Price | Cost bps | Ledger | +s | Tries | Channel | Tx or reason |
| ---: | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |
| 0 | `CBCVNXUMFA…` | submitted | 19 | 1.8338541 USDC | 15.0895986 XLM | 15.1654258 XLM | 0.120923 | 229.9 | 6112102 | 115 | 1 |  | [3fc243d0…](https://stellar.expert/explorer/testnet/tx/3fc243d0df5b2e81b49f3ba58172c0f4011ee7a0543f1fd22ad4f6c3a6030063) |
| 1 | `CDWUPWZE3V…` | submitted | 22 | 1.8338541 USDC | 15.0609228 XLM | 15.1366059 XLM | 0.121154 | 249.4 | 6112105 | 130 | 1 |  | [5f862cfc…](https://stellar.expert/explorer/testnet/tx/5f862cfc8e3fe7b1eb2beb91fe9b08d59708fa6f3f1b0df1354a9c78835403f1) |
| 2 | `CBDY7L3ZVZ…` | submitted | 48 | 1.8338541 USDC | 14.8288362 XLM | 14.903353 XLM | 0.123050 | 409.8 | 6112131 | 260 | 1 |  | [144742c5…](https://stellar.expert/explorer/testnet/tx/144742c5c8786f6dbac9c66f6ba122593d0921a749ac3b74a65e9a030158ac6c) |
| 3 | `CDMGSTBPKF…` | submitted | 46 | 1.8338541 USDC | 14.8456355 XLM | 14.9202367 XLM | 0.122911 | 398.0 | 6112129 | 250 | 1 |  | [16d3436f…](https://stellar.expert/explorer/testnet/tx/16d3436f646fab5c75384b4ba6c5c9f6e7babf9b41064772596332454cc3d0ca) |
| 4 | `CB4KOTC5FG…` | submitted | 37 | 1.8338541 USDC | 14.930062 XLM | 15.0050875 XLM | 0.122215 | 339.2 | 6112120 | 205 | 1 |  | [a9529eff…](https://stellar.expert/explorer/testnet/tx/a9529eff724e263124105ae949844eaff09b323a24fb21af2c1700aa191ad8eb) |
| 5 | `CAGYIRVRFK…` | submitted | 23 | 1.8338541 USDC | 15.0551974 XLM | 15.1308517 XLM | 0.121200 | 253.3 | 6112106 | 135 | 1 |  | [8be02aa8…](https://stellar.expert/explorer/testnet/tx/8be02aa8048d17c14ead4fd163da7502a9dda7eb80dc3353b3737d4803599eb9) |
| 6 | `CC6HC4YQDB…` | submitted | 9 | 3.6677082 USDC | 30.3928463 XLM | 30.5455742 XLM | 0.120073 | 158.0 | 6112092 | 65 | 1 |  | [439b0309…](https://stellar.expert/explorer/testnet/tx/439b0309c6f62670fe7f826c0dbd39dc817d4e873d9f767d766728789be70068) |
| 7 | `CAIRK2TQ7G…` | submitted | 20 | 3.6677082 USDC | 30.1619907 XLM | 30.3135585 XLM | 0.120992 | 235.8 | 6112103 | 120 | 1 |  | [4fcd86f3…](https://stellar.expert/explorer/testnet/tx/4fcd86f3146bba7ddaca0a67e510c59356eb89230cdd7fbe591b9c61a8d65f22) |
| 8 | `CBFTDDFJYA…` | submitted | 34 | 3.6677082 USDC | 29.911077 XLM | 30.061384 XLM | 0.122007 | 321.6 | 6112117 | 190 | 1 |  | [6d696c14…](https://stellar.expert/explorer/testnet/tx/6d696c143e4f3ea93948b793e971b7c35f7cab3cfb22de187d0e50d73f53cf71) |
| 9 | `CCFT4XIP3O…` | submitted | 38 | 3.6677082 USDC | 29.8431898 XLM | 29.9931556 XLM | 0.122285 | 345.1 | 6112121 | 210 | 1 |  | [849e38fe…](https://stellar.expert/explorer/testnet/tx/849e38fe4b9de4c9d5a6afdf0ecfbafbcda8cfa19cbf0ad95036bdd3a8f6c006) |
| 10 | `CBFKH724II…` | submitted | 31 | 1.8338541 USDC | 14.9810643 XLM | 15.0563461 XLM | 0.121799 | 304.0 | 6112114 | 175 | 1 |  | [708a319f…](https://stellar.expert/explorer/testnet/tx/708a319fdc091f2963c84d2c2c62510520fea82af7b94386c9e6bd31fb84a9a7) |
| 11 | `CB54RDR7OA…` | submitted | 1 | 1.8338541 USDC | 15.269232 XLM | 15.3459619 XLM | 0.119501 | 109.6 | 6112084 | 25 | 1 |  | [6ae58cb4…](https://stellar.expert/explorer/testnet/tx/6ae58cb4154cd3ca1a3b012afc35dcd54233a42f56975cacbbe79da2e07f5f15) |
| 12 | `CCSP4XT6XO…` | submitted | 7 | 1.8338541 USDC | 15.2109366 XLM | 15.2873735 XLM | 0.119959 | 148.3 | 6112090 | 55 | 1 |  | [0b652b81…](https://stellar.expert/explorer/testnet/tx/0b652b8138f4585b3fed5c9779f17b6ed12976dfd5553924cf6d9123785b3d23) |
| 13 | `CC6BTC55AL…` | submitted | 30 | 3.6677082 USDC | 29.9791963 XLM | 30.1298456 XLM | 0.121730 | 298.2 | 6112113 | 170 | 1 |  | [a5afb0ed…](https://stellar.expert/explorer/testnet/tx/a5afb0ed57201bb4cb16528799b1c0a877fc338ba64eb9c2150622f710d39456) |
| 14 | `CC6SOEDGNL…` | submitted | 36 | 3.6677082 USDC | 29.8771044 XLM | 30.0272407 XLM | 0.122146 | 333.4 | 6112119 | 200 | 1 |  | [6fa6398d…](https://stellar.expert/explorer/testnet/tx/6fa6398dca250631c508e1778a9976cc89c935730887fb19f3e7f53d1bb71e33) |
| 15 | `CB7AG5QY4B…` | submitted | 0 | 3.6677082 USDC | 30.5560272 XLM | 30.7095751 XLM | 0.119432 | 103.8 | 6112083 | 20 | 1 |  | [32e7804c…](https://stellar.expert/explorer/testnet/tx/32e7804ccf872e3b5275592a404cbd8f6320bc714baacb98192f8087949054ff) |
| 16 | `CDH6AXQU3L…` | submitted | 16 | 3.6677082 USDC | 30.2424898 XLM | 30.3944622 XLM | 0.120670 | 208.5 | 6112099 | 100 | 1 |  | [f93f1dc1…](https://stellar.expert/explorer/testnet/tx/f93f1dc17d0e73b535be5df14ec4c3cc872ca61c9e153440538b058c270ef3af) |
| 17 | `CCSZYKZY5D…` | submitted | 17 | 3.6677082 USDC | 30.2194572 XLM | 30.3713138 XLM | 0.120762 | 216.3 | 6112100 | 105 | 1 |  | [23277e3d…](https://stellar.expert/explorer/testnet/tx/23277e3dddd190545b2201c54650615b5fd42ae14e3d7fb55ac9d1c948207243) |
| 18 | `CD42PQEJEW…` | submitted | 21 | 3.6677082 USDC | 30.13905 XLM | 30.2905026 XLM | 0.121084 | 243.6 | 6112104 | 125 | 1 |  | [24887004…](https://stellar.expert/explorer/testnet/tx/248870047f32c76fa6bfa0825680a64c715b282075a1a6f035ed0086db68b175) |
| 19 | `CBOHPP55K3…` | submitted | 33 | 3.6677082 USDC | 29.9337577 XLM | 30.0841786 XLM | 0.121915 | 313.8 | 6112116 | 185 | 1 |  | [d0b49d2a…](https://stellar.expert/explorer/testnet/tx/d0b49d2a9e23cf8902611fa8de3f396c3e7c0e6cc122ad5cbca448b10482dcc0) |
| 20 | `CDN64WW6YQ…` | submitted | 42 | 1.8338541 USDC | 14.8793198 XLM | 14.9540903 XLM | 0.122632 | 374.5 | 6112125 | 230 | 1 |  | [1568f301…](https://stellar.expert/explorer/testnet/tx/1568f301d4371d51d50341ee3df7f7c6dd486952084b777ae3a49bbf7a84d086) |
| 21 | `CBB4XDA27G…` | submitted | 32 | 1.8338541 USDC | 14.9753845 XLM | 15.0506377 XLM | 0.121846 | 308.0 | 6112115 | 180 | 1 |  | [4dfa5b7a…](https://stellar.expert/explorer/testnet/tx/4dfa5b7ac6d610769ae6812fbc22aed3cc282b58de922add9861fc5a6a761151) |
| 22 | `CB6QIBH7CW…` | submitted | 8 | 1.8338541 USDC | 15.2051255 XLM | 15.2815332 XLM | 0.120005 | 152.2 | 6112091 | 60 | 1 |  | [d2e9e84a…](https://stellar.expert/explorer/testnet/tx/d2e9e84a9802efbf9b50bf9d2fe39a740376cc004f6a77f3499e9c4089fa80ef) |
| 23 | `CCEXQMZIGM…` | submitted | 3 | 1.8338541 USDC | 15.2517083 XLM | 15.3283501 XLM | 0.119638 | 121.2 | 6112086 | 35 | 1 |  | [3a16fa9f…](https://stellar.expert/explorer/testnet/tx/3a16fa9ff037d2360afd8b759c0393cd0a2649890614df01b895c7fd4ab85bf2) |
| 24 | `CAKAEVTWNA…` | submitted | 47 | 3.6677082 USDC | 29.6744803 XLM | 29.8235983 XLM | 0.122980 | 403.9 | 6112130 | 255 | 1 |  | [60981248…](https://stellar.expert/explorer/testnet/tx/60981248da01b7d02168e852fa3c78fb1f68282345670223b01362c2ba8fe309) |
| 25 | `CBCJAN2ABW…` | submitted | 5 | 3.6677082 USDC | 30.4626204 XLM | 30.6156989 XLM | 0.119798 | 134.8 | 6112088 | 45 | 1 |  | [993ce3f1…](https://stellar.expert/explorer/testnet/tx/993ce3f1881c572c79428f3eae42ab0c69ea51ef8d24efbc6a1cae02dfc79463) |
| 26 | `CDOX5MZBNX…` | submitted | 12 | 3.6677082 USDC | 30.3348843 XLM | 30.487321 XLM | 0.120303 | 177.4 | 6112095 | 80 | 1 |  | [b6bbfa68…](https://stellar.expert/explorer/testnet/tx/b6bbfa68e6f777a8570017a4fe8202fd3d190d1e64a5a438db0f0232bbd4d18f) |
| 27 | `CA6RJNBHJ5…` | submitted | 4 | 3.6677082 USDC | 30.4859318 XLM | 30.6391275 XLM | 0.119707 | 127.0 | 6112087 | 40 | 1 |  | [33680b21…](https://stellar.expert/explorer/testnet/tx/33680b219a202ecc44615b404eefa4811d014ab1ebf47b0d153f91ba1e5d309e) |
| 28 | `CCNZS43F4L…` | submitted | 41 | 3.6677082 USDC | 29.7755337 XLM | 29.9251595 XLM | 0.122563 | 368.6 | 6112124 | 225 | 1 |  | [6ac43145…](https://stellar.expert/explorer/testnet/tx/6ac431453abe28c5477a934d8f1291036f25b07a529837887a4e1ca66cfcb683) |
| 29 | `CDJQZJR7ZV…` | submitted | 39 | 3.6677082 USDC | 29.8206121 XLM | 29.9704645 XLM | 0.122377 | 352.9 | 6112122 | 215 | 1 |  | [04634aaf…](https://stellar.expert/explorer/testnet/tx/04634aaf883aac02d7ae55033079ca3356a4dd00fd0083d695c803e9338c21ed) |
| 30 | `CCMTWBCZXG…` | submitted | 27 | 1.8338541 USDC | 15.0209139 XLM | 15.0963959 XLM | 0.121476 | 276.7 | 6112110 | 155 | 1 |  | [bbbc44f5…](https://stellar.expert/explorer/testnet/tx/bbbc44f58cc86254c6d07185137d195ee6badea57a1f1831a01fd4e373dce323) |
| 31 | `CCWBGTNZ4S…` | submitted | 35 | 1.8338541 USDC | 14.9470337 XLM | 15.0221445 XLM | 0.122077 | 327.5 | 6112118 | 195 | 1 |  | [29f9c1bd…](https://stellar.expert/explorer/testnet/tx/29f9c1bd1e6545399d4bc1e97b47e7c8442af43c622c3357e4442c6b42c6d6e4) |
| 32 | `CDAIKNG6G5…` | submitted | 15 | 3.6677082 USDC | 30.2655488 XLM | 30.417637 XLM | 0.120578 | 200.7 | 6112098 | 95 | 1 |  | [c71decdd…](https://stellar.expert/explorer/testnet/tx/c71decddab1b99a315d971323c291ab8f25afa3e47e5cb5cd3cf85b93075c754) |
| 33 | `CCD5Y6QNVN…` | submitted | 44 | 3.6677082 USDC | 29.7305574 XLM | 29.8799572 XLM | 0.122748 | 384.3 | 6112127 | 240 | 1 |  | [4fa9c90c…](https://stellar.expert/explorer/testnet/tx/4fa9c90c634bec9a5eed3f11f8f6767bc369580fea447c2c4aed058e3a564095) |
| 34 | `CC6ROEF3LP…` | submitted | 11 | 3.6677082 USDC | 30.3580491 XLM | 30.5106022 XLM | 0.120211 | 169.7 | 6112094 | 75 | 1 |  | [6de97f7b…](https://stellar.expert/explorer/testnet/tx/6de97f7b2333218a8fd78c9ac74c049951bd2ed48035c31deb7a64b696cb14d2) |
| 35 | `CDMCDWOBCM…` | submitted | 40 | 3.6677082 USDC | 29.7980601 XLM | 29.9477991 XLM | 0.122470 | 360.8 | 6112123 | 220 | 1 |  | [550646b2…](https://stellar.expert/explorer/testnet/tx/550646b2caf8933c41c35eee70c579915a78fc17882e6aaff8d5b4442017ca23) |
| 36 | `CA3BYAUDPX…` | submitted | 45 | 3.6677082 USDC | 29.7081075 XLM | 29.8573945 XLM | 0.122841 | 392.2 | 6112128 | 245 | 1 |  | [e580c982…](https://stellar.expert/explorer/testnet/tx/e580c9823eda37060408d55c2a87049131f66b12e3d19a41c87a95dd4eee8996) |
| 37 | `CBSRCVRPMB…` | submitted | 13 | 3.6677082 USDC | 30.311746 XLM | 30.4640664 XLM | 0.120395 | 185.2 | 6112096 | 85 | 1 |  | [d3050737…](https://stellar.expert/explorer/testnet/tx/d3050737322e10a0d9873155d2d5a2f57c59d6cb5d34170d7d4d9deecb87ef1d) |
| 38 | `CAE4I6FT25…` | submitted | 29 | 3.6677082 USDC | 30.0019546 XLM | 30.1527182 XLM | 0.121638 | 290.4 | 6112112 | 165 | 1 |  | [6361f234…](https://stellar.expert/explorer/testnet/tx/6361f234e620dd57e6e1de5f85ec60ecde0868a8e8671b6730ac7180417ed46d) |
| 39 | `CDF63O6FU6…` | submitted | 26 | 3.6677082 USDC | 30.0589637 XLM | 30.2100138 XLM | 0.121407 | 270.9 | 6112109 | 150 | 1 |  | [4d3e03d7…](https://stellar.expert/explorer/testnet/tx/4d3e03d709692f32c7134fae7af921f99d18247356f2716baf7da31536c75854) |
| 40 | `CD6BNB475J…` | submitted | 25 | 1.8338541 USDC | 15.038041 XLM | 15.1136091 XLM | 0.121338 | 265.0 | 6112108 | 145 | 1 |  | [e2169da7…](https://stellar.expert/explorer/testnet/tx/e2169da79447c8fc604aebae12343818ff1860bce0b27d6c3e300c663cdc3052) |
| 41 | `CCK7WGSECE…` | submitted | 43 | 1.8338541 USDC | 14.8736978 XLM | 14.9484401 XLM | 0.122679 | 378.4 | 6112126 | 235 | 1 |  | [a7792825…](https://stellar.expert/explorer/testnet/tx/a779282589b7ec891a66d97d0bf5e00b5405f727aaa5cc3aabea0a1f8905ca45) |
| 42 | `CAGJYQKWXE…` | submitted | 10 | 1.8338541 USDC | 15.187712 XLM | 15.2640322 XLM | 0.120142 | 163.8 | 6112093 | 70 | 1 |  | [df451503…](https://stellar.expert/explorer/testnet/tx/df45150395eefb1b2e1d90d65bfff0b510629f5b29d53c7ed5088239031d3432) |
| 43 | `CDTIR656TT…` | submitted | 18 | 3.6677082 USDC | 30.1964509 XLM | 30.3481919 XLM | 0.120854 | 224.1 | 6112101 | 110 | 1 |  | [8b46586b…](https://stellar.expert/explorer/testnet/tx/8b46586b90f075316ac8605188e7bc45ed3f4a0aedcd6f9ba663bdf42f4cea0f) |
| 44 | `CCJQRGQV2H…` | submitted | 6 | 3.6677082 USDC | 30.4393357 XLM | 30.5922972 XLM | 0.119890 | 142.5 | 6112089 | 50 | 1 |  | [46e03b62…](https://stellar.expert/explorer/testnet/tx/46e03b627b1eb8dc2e1717cb78792511fabb91b7ec48351fbd68162d61b09f9c) |
| 45 | `CDXOR37ZRY…` | submitted | 28 | 3.6677082 USDC | 30.0247387 XLM | 30.1756168 XLM | 0.121545 | 282.6 | 6112111 | 160 | 1 |  | [3e124da3…](https://stellar.expert/explorer/testnet/tx/3e124da3bc6cc49100dc5a955e87e39b45851850fa848b4cfb1bf3b6c67a4fb9) |
| 46 | `CBKPAGKCMT…` | submitted | 24 | 3.6677082 USDC | 30.0932472 XLM | 30.2444696 XLM | 0.121269 | 259.2 | 6112107 | 140 | 1 |  | [0ceeb1d0…](https://stellar.expert/explorer/testnet/tx/0ceeb1d08bcb5181ad72254cedeacec9bbdd480c0dc8d6768ea64516ee9a5055) |
| 47 | `CAOKK43Y3E…` | submitted | 14 | 3.6677082 USDC | 30.2886342 XLM | 30.4408384 XLM | 0.120486 | 193.0 | 6112097 | 90 | 1 |  | [6ba5651a…](https://stellar.expert/explorer/testnet/tx/6ba5651a1ad3bbe6b437980896f6cb9b5bccc603281996c15d18512d0c87a8ee) |
| 48 | `CCIBGLVB6P…` | submitted | 2 | 3.6677082 USDC | 30.5209492 XLM | 30.6743209 XLM | 0.119569 | 115.4 | 6112085 | 30 | 1 |  | [264fd2f0…](https://stellar.expert/explorer/testnet/tx/264fd2f0b4a106b20f4441c6fad7f1d8edef35c9d8ca6470b3fbd9784661f3f4) |
| 49 | `CC7W7NXQRS…` | submitted | 49 | 3.6677082 USDC | 29.6409103 XLM | 29.7898596 XLM | 0.123119 | 415.7 | 6112132 | 265 | 1 |  | [55c1d48f…](https://stellar.expert/explorer/testnet/tx/55c1d48f3cb1c88bcb23abeb3457623834fb95520231f8f28e121c4b17549bd6) |

## close signal `640efa9e75bdc3cf…`

| Metric | Value |
| --- | --- |
| Size | 10000 bps |
| Job | done |
| Commit | ledger 6112135, [a600e76c…](https://stellar.expert/explorer/testnet/tx/a600e76ccfcd89c24b3cc778d498657e60bf63add64ea78d4192a2b4d466a263) |
| Vaults | 50 in the fleet, 50 results in the job |
| Submitted / skipped / failed / missing | 0 / 50 / 0 / 0 |
| Plan | budget none; skipped by the plan: 50× pool price is further from the oracle than the enclave allows; shuffled order, at most 1 swap in flight |
| Skip reasons | 50× pool price is further from the oracle than the enclave allows |
| Fail reasons | none |
| Commit to first fill |  |
| Commit to last fill |  |
| Ledgers spanned by fills |  |
| Wall time, commit to job end | 19 s |
| Total in | 0 |
| Total out | 0 |
| Average fill price |  |
| Fill price range |  |
| Cost vs oracle, median / worst |  |
| Market before | 9652.4508912 USDC / 79161.1074165 XLM; pool 0.121934, oracle 0.117967 USDC/XLM (pool 336 bps off); ledger 6112134 |
| Market after | 9652.4508912 USDC / 79161.1074165 XLM; pool 0.121934, oracle 0.117967 USDC/XLM (pool 336 bps off); ledger 6112137 |

### Per vault (close)

| # | Vault | Status | Order | In | Min out | Out | Price | Cost bps | Ledger | +s | Tries | Channel | Tx or reason |
| ---: | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |
| 0 | `CBCVNXUMFA…` | skipped |  |  |  |  |  |  |  |  | 1 |  | pool price is further from the oracle than the enclave allows |
| 1 | `CDWUPWZE3V…` | skipped |  |  |  |  |  |  |  |  | 1 |  | pool price is further from the oracle than the enclave allows |
| 2 | `CBDY7L3ZVZ…` | skipped |  |  |  |  |  |  |  |  | 1 |  | pool price is further from the oracle than the enclave allows |
| 3 | `CDMGSTBPKF…` | skipped |  |  |  |  |  |  |  |  | 1 |  | pool price is further from the oracle than the enclave allows |
| 4 | `CB4KOTC5FG…` | skipped |  |  |  |  |  |  |  |  | 1 |  | pool price is further from the oracle than the enclave allows |
| 5 | `CAGYIRVRFK…` | skipped |  |  |  |  |  |  |  |  | 1 |  | pool price is further from the oracle than the enclave allows |
| 6 | `CC6HC4YQDB…` | skipped |  |  |  |  |  |  |  |  | 1 |  | pool price is further from the oracle than the enclave allows |
| 7 | `CAIRK2TQ7G…` | skipped |  |  |  |  |  |  |  |  | 1 |  | pool price is further from the oracle than the enclave allows |
| 8 | `CBFTDDFJYA…` | skipped |  |  |  |  |  |  |  |  | 1 |  | pool price is further from the oracle than the enclave allows |
| 9 | `CCFT4XIP3O…` | skipped |  |  |  |  |  |  |  |  | 1 |  | pool price is further from the oracle than the enclave allows |
| 10 | `CBFKH724II…` | skipped |  |  |  |  |  |  |  |  | 1 |  | pool price is further from the oracle than the enclave allows |
| 11 | `CB54RDR7OA…` | skipped |  |  |  |  |  |  |  |  | 1 |  | pool price is further from the oracle than the enclave allows |
| 12 | `CCSP4XT6XO…` | skipped |  |  |  |  |  |  |  |  | 1 |  | pool price is further from the oracle than the enclave allows |
| 13 | `CC6BTC55AL…` | skipped |  |  |  |  |  |  |  |  | 1 |  | pool price is further from the oracle than the enclave allows |
| 14 | `CC6SOEDGNL…` | skipped |  |  |  |  |  |  |  |  | 1 |  | pool price is further from the oracle than the enclave allows |
| 15 | `CB7AG5QY4B…` | skipped |  |  |  |  |  |  |  |  | 1 |  | pool price is further from the oracle than the enclave allows |
| 16 | `CDH6AXQU3L…` | skipped |  |  |  |  |  |  |  |  | 1 |  | pool price is further from the oracle than the enclave allows |
| 17 | `CCSZYKZY5D…` | skipped |  |  |  |  |  |  |  |  | 1 |  | pool price is further from the oracle than the enclave allows |
| 18 | `CD42PQEJEW…` | skipped |  |  |  |  |  |  |  |  | 1 |  | pool price is further from the oracle than the enclave allows |
| 19 | `CBOHPP55K3…` | skipped |  |  |  |  |  |  |  |  | 1 |  | pool price is further from the oracle than the enclave allows |
| 20 | `CDN64WW6YQ…` | skipped |  |  |  |  |  |  |  |  | 1 |  | pool price is further from the oracle than the enclave allows |
| 21 | `CBB4XDA27G…` | skipped |  |  |  |  |  |  |  |  | 1 |  | pool price is further from the oracle than the enclave allows |
| 22 | `CB6QIBH7CW…` | skipped |  |  |  |  |  |  |  |  | 1 |  | pool price is further from the oracle than the enclave allows |
| 23 | `CCEXQMZIGM…` | skipped |  |  |  |  |  |  |  |  | 1 |  | pool price is further from the oracle than the enclave allows |
| 24 | `CAKAEVTWNA…` | skipped |  |  |  |  |  |  |  |  | 1 |  | pool price is further from the oracle than the enclave allows |
| 25 | `CBCJAN2ABW…` | skipped |  |  |  |  |  |  |  |  | 1 |  | pool price is further from the oracle than the enclave allows |
| 26 | `CDOX5MZBNX…` | skipped |  |  |  |  |  |  |  |  | 1 |  | pool price is further from the oracle than the enclave allows |
| 27 | `CA6RJNBHJ5…` | skipped |  |  |  |  |  |  |  |  | 1 |  | pool price is further from the oracle than the enclave allows |
| 28 | `CCNZS43F4L…` | skipped |  |  |  |  |  |  |  |  | 1 |  | pool price is further from the oracle than the enclave allows |
| 29 | `CDJQZJR7ZV…` | skipped |  |  |  |  |  |  |  |  | 1 |  | pool price is further from the oracle than the enclave allows |
| 30 | `CCMTWBCZXG…` | skipped |  |  |  |  |  |  |  |  | 1 |  | pool price is further from the oracle than the enclave allows |
| 31 | `CCWBGTNZ4S…` | skipped |  |  |  |  |  |  |  |  | 1 |  | pool price is further from the oracle than the enclave allows |
| 32 | `CDAIKNG6G5…` | skipped |  |  |  |  |  |  |  |  | 1 |  | pool price is further from the oracle than the enclave allows |
| 33 | `CCD5Y6QNVN…` | skipped |  |  |  |  |  |  |  |  | 1 |  | pool price is further from the oracle than the enclave allows |
| 34 | `CC6ROEF3LP…` | skipped |  |  |  |  |  |  |  |  | 1 |  | pool price is further from the oracle than the enclave allows |
| 35 | `CDMCDWOBCM…` | skipped |  |  |  |  |  |  |  |  | 1 |  | pool price is further from the oracle than the enclave allows |
| 36 | `CA3BYAUDPX…` | skipped |  |  |  |  |  |  |  |  | 1 |  | pool price is further from the oracle than the enclave allows |
| 37 | `CBSRCVRPMB…` | skipped |  |  |  |  |  |  |  |  | 1 |  | pool price is further from the oracle than the enclave allows |
| 38 | `CAE4I6FT25…` | skipped |  |  |  |  |  |  |  |  | 1 |  | pool price is further from the oracle than the enclave allows |
| 39 | `CDF63O6FU6…` | skipped |  |  |  |  |  |  |  |  | 1 |  | pool price is further from the oracle than the enclave allows |
| 40 | `CD6BNB475J…` | skipped |  |  |  |  |  |  |  |  | 1 |  | pool price is further from the oracle than the enclave allows |
| 41 | `CCK7WGSECE…` | skipped |  |  |  |  |  |  |  |  | 1 |  | pool price is further from the oracle than the enclave allows |
| 42 | `CAGJYQKWXE…` | skipped |  |  |  |  |  |  |  |  | 1 |  | pool price is further from the oracle than the enclave allows |
| 43 | `CDTIR656TT…` | skipped |  |  |  |  |  |  |  |  | 1 |  | pool price is further from the oracle than the enclave allows |
| 44 | `CCJQRGQV2H…` | skipped |  |  |  |  |  |  |  |  | 1 |  | pool price is further from the oracle than the enclave allows |
| 45 | `CDXOR37ZRY…` | skipped |  |  |  |  |  |  |  |  | 1 |  | pool price is further from the oracle than the enclave allows |
| 46 | `CBKPAGKCMT…` | skipped |  |  |  |  |  |  |  |  | 1 |  | pool price is further from the oracle than the enclave allows |
| 47 | `CAOKK43Y3E…` | skipped |  |  |  |  |  |  |  |  | 1 |  | pool price is further from the oracle than the enclave allows |
| 48 | `CCIBGLVB6P…` | skipped |  |  |  |  |  |  |  |  | 1 |  | pool price is further from the oracle than the enclave allows |
| 49 | `CC7W7NXQRS…` | skipped |  |  |  |  |  |  |  |  | 1 |  | pool price is further from the oracle than the enclave allows |

