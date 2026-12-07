# Run 5: fair allocation, five channel accounts (close)

Started 2026-12-06T19:23:08.104Z, finished 2026-12-06T19:24:51.101Z. testnet, factory `CCKUVEBZVESWSLUD2DSOOLS5FGBASH6IJLWTV3LUFZLHYFLKSNBQZ7OY`, pool `CDVB6O3WX24AAZ77SQRN52ABU4ECB66N36FG5BFVPTV54DPG3V6MOTOD`. 50 vaults, leader `GB4WD4GAGH2IX2MZI5MSTTI4AU5UPOMRZDTMWKYJMQ4LLY7LCHP6EEXD`, relayer `GAYYIQZWRTQEP4XMPRSVKSXXRI3ANCXDWOA4BX6YF2HG5H3M5TTQ2VDS` with 5 channel accounts, code 2ddfdba+dirty.

Prices are USDC per XLM. Cost is the fill against the Reflector price read just before the commit, in bps: positive means worse for the vault (paid more on a buy, received less on a sell). Times are ledger close times, counted from the commit transaction's ledger.

## close signal `7776ba327de17af1…`

| Metric | Value |
| --- | --- |
| Size | 10000 bps |
| Job | done |
| Commit | ledger 6112269, [9abf164f…](https://stellar.expert/explorer/testnet/tx/9abf164f02215dd3d1a85a1f4860559fb3af204d9b1a3f0e692d9ceddaf5624a) |
| Vaults | 50 in the fleet, 50 results in the job |
| Submitted / skipped / failed / missing | 50 / 0 / 0 / 0 |
| Plan | budget 1266.4839372 on CDVB6O3W…; skipped by the plan: none; shuffled order, at most 5 swaps in flight |
| Skip reasons | none |
| Fail reasons | none |
| Commit to first fill | 35 s (ledger 6112276) |
| Commit to last fill | 90 s (ledger 6112287) |
| Ledgers spanned by fills | 12 |
| Wall time, commit to job end | 98 s |
| Total in | 1266.4839344 XLM |
| Total out | 145.5545244 USDC |
| Average fill price | 0.114928 |
| Fill price range | 0.113190 to 0.116673 |
| Cost vs oracle, median / worst | 257.4 / 400.4 bps |
| Market before | 9493.3396267 USDC / 80519.5345783 XLM; pool 0.117901, oracle 0.117910 USDC/XLM (pool -1 bps off); ledger 6112267 |
| Market after | 9347.7851023 USDC / 81779.6860929 XLM; pool 0.114304, oracle 0.117910 USDC/XLM (pool -306 bps off); ledger 6112287 |

### Per vault (close)

| # | Vault | Status | Order | In | Min out | Out | Price | Cost bps | Ledger | +s | Tries | Channel | Tx or reason |
| ---: | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |
| 0 | `CBCVNXUMFA…` | submitted | 19 | 34.3564221 XLM | 3.9401187 USDC | 3.9546054 USDC | 0.115105 | 237.9 | 6112280 | 55 | 1 | `GDMP7MWD…` | [67ae2324…](https://stellar.expert/explorer/testnet/tx/67ae2324686870c2ff97717b5304a4932373c569e55012fdbc9d95761f0f8e24) |
| 1 | `CDWUPWZE3V…` | submitted | 39 | 34.2874184 XLM | 3.8873126 USDC | 3.8984412 USDC | 0.113699 | 357.2 | 6112285 | 80 | 1 | `GAY37DGF…` | [f03958f5…](https://stellar.expert/explorer/testnet/tx/f03958f545566a70799d5d9e8d3efaecd3fc350dee0e68fa037e0850dbb6b423) |
| 2 | `CBDY7L3ZVZ…` | submitted | 42 | 34.0789319 XLM | 3.8636853 USDC | 3.8798922 USDC | 0.113850 | 344.3 | 6112285 | 80 | 1 | `GCGA2IDK…` | [8ec70078…](https://stellar.expert/explorer/testnet/tx/8ec70078d9c75619ff967f2293ebc41d6aefba9050c7cca3df969543ddf4e1e0) |
| 3 | `CDMGSTBPKF…` | submitted | 36 | 33.9922628 XLM | 3.8660205 USDC | 3.8764383 USDC | 0.114039 | 328.3 | 6112284 | 75 | 1 | `GC62NYOS…` | [9935fdd3…](https://stellar.expert/explorer/testnet/tx/9935fdd3a3fd050b4211ea938e374ef129c63f542f7ac810797ebde584ace245) |
| 4 | `CB4KOTC5FG…` | submitted | 34 | 33.7085696 XLM | 3.8337686 USDC | 3.8491751 USDC | 0.114190 | 315.5 | 6112284 | 75 | 1 | `GDMP7MWD…` | [a760c54a…](https://stellar.expert/explorer/testnet/tx/a760c54a48c2613694f107dd782fc99f44c37308021ebd449b4e6110fce993c7) |
| 5 | `CAGYIRVRFK…` | submitted | 7 | 33.5145832 XLM | 3.8803435 USDC | 3.8998428 USDC | 0.116363 | 131.3 | 6112277 | 40 | 1 | `GDEWY34N…` | [60d83ff2…](https://stellar.expert/explorer/testnet/tx/60d83ff27b66195069e42a989edb61030303c8884293b6890b7bc0fc41425fb7) |
| 6 | `CC6HC4YQDB…` | submitted | 49 | 20.5544393 XLM | 2.3160645 USDC | 2.3277031 USDC | 0.113246 | 395.6 | 6112287 | 90 | 1 | `GDEWY34N…` | [3ce13b5b…](https://stellar.expert/explorer/testnet/tx/3ce13b5b3c69032751543ad2ae4fcccc18bdb829a4f0c299e88355b39c446f4e) |
| 7 | `CAIRK2TQ7G…` | submitted | 15 | 20.5003827 XLM | 2.3588973 USDC | 2.3707511 USDC | 0.115644 | 192.2 | 6112279 | 50 | 1 | `GDMP7MWD…` | [bb5f2620…](https://stellar.expert/explorer/testnet/tx/bb5f262025bfc113a1c37407c0221ff3b00e141695ce24ee7e0e66725b65c87f) |
| 8 | `CBFTDDFJYA…` | submitted | 16 | 20.6245351 XLM | 2.3731794 USDC | 2.3787827 USDC | 0.115338 | 218.2 | 6112279 | 50 | 1 | `GC62NYOS…` | [614ad537…](https://stellar.expert/explorer/testnet/tx/614ad537493fa59b6be893851a90e4fb15e4ac498191b66322fa482e2fca1590) |
| 9 | `CCFT4XIP3O…` | submitted | 30 | 20.2494729 XLM | 2.3099381 USDC | 2.3192244 USDC | 0.114533 | 286.5 | 6112283 | 70 | 1 | `GAY37DGF…` | [0bd2700e…](https://stellar.expert/explorer/testnet/tx/0bd2700ef24e5fafe06a1f6f90b18e3eedc80855c059c15acb43559344ff0739) |
| 10 | `CBFKH724II…` | submitted | 13 | 34.2796901 XLM | 3.9563096 USDC | 3.9701997 USDC | 0.115818 | 177.5 | 6112278 | 45 | 1 | `GAY37DGF…` | [cfa96844…](https://stellar.expert/explorer/testnet/tx/cfa968446068e3f1cb116aa0820a167c29775e2bcaf17887f29611f82caa57e2) |
| 11 | `CB54RDR7OA…` | submitted | 8 | 34.0437199 XLM | 3.9415818 USDC | 3.9581229 USDC | 0.116266 | 139.5 | 6112277 | 40 | 1 | `GCGA2IDK…` | [c98c7991…](https://stellar.expert/explorer/testnet/tx/c98c79919faf13ae15ae57099270cf3e9ff585f2da50cafe4c85a2eb326205ea) |
| 12 | `CCSP4XT6XO…` | submitted | 14 | 33.5935187 XLM | 3.8648531 USDC | 3.8771701 USDC | 0.115414 | 211.7 | 6112279 | 50 | 1 | `GDEWY34N…` | [7af65dd7…](https://stellar.expert/explorer/testnet/tx/7af65dd7fd3479d3f523fd0ff366d67eb63b4b6722a34df9f974b09cbb031c15) |
| 13 | `CC6BTC55AL…` | submitted | 27 | 20.3427933 XLM | 2.325967 USDC | 2.3345739 USDC | 0.114762 | 267.0 | 6112282 | 65 | 1 | `GAY37DGF…` | [beb33a40…](https://stellar.expert/explorer/testnet/tx/beb33a408f1eb974f1e46183be79e234bb35976e10e6f8cc0d0672e8f0e298ba) |
| 14 | `CC6SOEDGNL…` | submitted | 47 | 20.5393371 XLM | 2.3209123 USDC | 2.3294584 USDC | 0.113414 | 381.3 | 6112286 | 85 | 1 | `GDMP7MWD…` | [fde9b08c…](https://stellar.expert/explorer/testnet/tx/fde9b08c1b8abeebe6ecc1cbc8e9d7212b15ca5689eba4c11d4e0a209da8a283) |
| 15 | `CB7AG5QY4B…` | submitted | 44 | 20.6638952 XLM | 2.3349837 USDC | 2.3447588 USDC | 0.113471 | 376.5 | 6112286 | 85 | 1 | `GCGA2IDK…` | [500b8050…](https://stellar.expert/explorer/testnet/tx/500b80501d8b1f690b65aff977c02b5efe80387063dedbae2b1059109405addc) |
| 16 | `CDH6AXQU3L…` | submitted | 35 | 20.5947951 XLM | 2.3426765 USDC | 2.3532724 USDC | 0.114265 | 309.1 | 6112284 | 75 | 1 | `GCGA2IDK…` | [6aeee245…](https://stellar.expert/explorer/testnet/tx/6aeee245d3bb535a18abe0f38773019c7c2ae9727d1f4f5f315ecd4e2fb33ff5) |
| 17 | `CCSZYKZY5D…` | submitted | 22 | 20.5502254 XLM | 2.3571716 USDC | 2.3670288 USDC | 0.115183 | 231.3 | 6112280 | 55 | 1 | `GCGA2IDK…` | [660e91fb…](https://stellar.expert/explorer/testnet/tx/660e91fb5241e42490dcdb1676fa939c96019cb60f448ae6181546ee74e24d77) |
| 18 | `CD42PQEJEW…` | submitted | 18 | 20.3912569 XLM | 2.3463437 USDC | 2.3569487 USDC | 0.115586 | 197.1 | 6112279 | 50 | 1 | `GAY37DGF…` | [36deeffd…](https://stellar.expert/explorer/testnet/tx/36deeffd96a1bfb4a64ad9e026d3224a13b9f301d89a6a3ca68510d92a7703b1) |
| 19 | `CBOHPP55K3…` | submitted | 11 | 20.4085922 XLM | 2.3558099 USDC | 2.3676482 USDC | 0.116012 | 161.0 | 6112278 | 45 | 1 | `GC62NYOS…` | [186e0dc3…](https://stellar.expert/explorer/testnet/tx/186e0dc39095d9cc7e21669499cbd3e0221165f9b5ed53dc0450ee969e61dad2) |
| 20 | `CDN64WW6YQ…` | submitted | 43 | 34.3432915 XLM | 3.8800877 USDC | 3.8995857 USDC | 0.113547 | 370.0 | 6112286 | 85 | 1 | `GDEWY34N…` | [68d8c51e…](https://stellar.expert/explorer/testnet/tx/68d8c51ec74adebc1f4cfaa7f502c7fbe72761a1dc18379341118fe053fcb1b3) |
| 21 | `CBB4XDA27G…` | submitted | 0 | 33.9493295 XLM | 3.9411774 USDC | 3.9609824 USDC | 0.116673 | 104.9 | 6112276 | 35 | 1 | `GCGA2IDK…` | [06695acc…](https://stellar.expert/explorer/testnet/tx/06695acc8404f6263bd808cd63db0c1db3218d2a469b383e3b681f90dd1df73e) |
| 22 | `CB6QIBH7CW…` | submitted | 38 | 33.9472786 XLM | 3.8487653 USDC | 3.8681059 USDC | 0.113945 | 336.3 | 6112285 | 80 | 1 | `GC62NYOS…` | [8a6aeb2e…](https://stellar.expert/explorer/testnet/tx/8a6aeb2e8cf01ba1ecfddb33ff4a21f8b555ee85720d84fcb3c8e27fb392a0cb) |
| 23 | `CCEXQMZIGM…` | submitted | 3 | 33.7396258 XLM | 3.916843 USDC | 3.9332338 USDC | 0.116576 | 113.2 | 6112276 | 35 | 1 | `GDMP7MWD…` | [7d199b2a…](https://stellar.expert/explorer/testnet/tx/7d199b2a4779e29e22465efa73ff70fd626f83fe1f1db0a58dd4dff37d825697) |
| 24 | `CAKAEVTWNA…` | submitted | 1 | 20.3913834 XLM | 2.36763 USDC | 2.3755625 USDC | 0.116498 | 119.7 | 6112276 | 35 | 1 | `GDEWY34N…` | [880c4957…](https://stellar.expert/explorer/testnet/tx/880c49574399579e33ccc03272a644dfc9cf885fb269735267e22ed74c104525) |
| 25 | `CBCJAN2ABW…` | submitted | 37 | 20.4251062 XLM | 2.3233791 USDC | 2.3307994 USDC | 0.114114 | 321.9 | 6112284 | 75 | 1 | `GDEWY34N…` | [a2f396c8…](https://stellar.expert/explorer/testnet/tx/a2f396c89bd2dd55fbe444859796d956b5891ec5d1269a9ddfeafc95c88ad2ff) |
| 26 | `CDOX5MZBNX…` | submitted | 32 | 20.394843 XLM | 2.326517 USDC | 2.3370337 USDC | 0.114589 | 281.6 | 6112283 | 70 | 1 | `GDMP7MWD…` | [96c44da3…](https://stellar.expert/explorer/testnet/tx/96c44da3de7f069fa637d80c7c3335c865b50502a2d843dfcc435ac72d87fdc7) |
| 27 | `CA6RJNBHJ5…` | submitted | 6 | 20.5228587 XLM | 2.3765309 USDC | 2.3821026 USDC | 0.116071 | 156.0 | 6112277 | 40 | 1 | `GDMP7MWD…` | [3118a2e7…](https://stellar.expert/explorer/testnet/tx/3118a2e7a939c4c1af82d1ddc1bb17cdc82500d188582f95a85e102397494f62) |
| 28 | `CCNZS43F4L…` | submitted | 45 | 20.3793521 XLM | 2.3028387 USDC | 2.3101651 USDC | 0.113358 | 386.1 | 6112286 | 85 | 1 | `GC62NYOS…` | [b4149be7…](https://stellar.expert/explorer/testnet/tx/b4149be7106421c5afffde122b16bf1f8fcc322bc8ded4d96d8a58734c899f8e) |
| 29 | `CDJQZJR7ZV…` | submitted | 5 | 20.3556619 XLM | 2.3571745 USDC | 2.3638836 USDC | 0.116129 | 151.1 | 6112277 | 40 | 1 | `GAY37DGF…` | [d4968b02…](https://stellar.expert/explorer/testnet/tx/d4968b021ad32cdc4225e6c8ad4b9d8d898312c176ed406521085c9542386e74) |
| 30 | `CCMTWBCZXG…` | submitted | 23 | 34.2727356 XLM | 3.9305252 USDC | 3.9502766 USDC | 0.115260 | 224.8 | 6112280 | 55 | 1 | `GAY37DGF…` | [695694ad…](https://stellar.expert/explorer/testnet/tx/695694adf471e120ec0f6ff2b38d842981f4f0df190d1c488967db9e3c910b33) |
| 31 | `CCWBGTNZ4S…` | submitted | 10 | 33.7010598 XLM | 3.8895559 USDC | 3.899928 USDC | 0.115721 | 185.7 | 6112278 | 45 | 1 | `GDEWY34N…` | [7f8f45e5…](https://stellar.expert/explorer/testnet/tx/7f8f45e50e2117c1614d6ba1fcd4ed5589b75c1bcc8c79f2b2753b43a85ef804) |
| 32 | `CDAIKNG6G5…` | submitted | 31 | 20.6306974 XLM | 2.353415 USDC | 2.3597398 USDC | 0.114380 | 299.4 | 6112283 | 70 | 1 | `GDEWY34N…` | [120fdace…](https://stellar.expert/explorer/testnet/tx/120fdace49be02d384fa10258b688987b62f706a9695c210aeeb0b09bfc882e9) |
| 33 | `CCD5Y6QNVN…` | submitted | 20 | 20.5384827 XLM | 2.355825 USDC | 2.3613231 USDC | 0.114971 | 249.3 | 6112280 | 55 | 1 | `GDEWY34N…` | [353e9b82…](https://stellar.expert/explorer/testnet/tx/353e9b82bb9af8854c559a379ef7b89b9910c750f21e762f17744fa48ce68757) |
| 34 | `CC6ROEF3LP…` | submitted | 48 | 20.3778502 XLM | 2.2961715 USDC | 2.3065587 USDC | 0.113190 | 400.4 | 6112287 | 90 | 1 | `GCGA2IDK…` | [19aa4887…](https://stellar.expert/explorer/testnet/tx/19aa488700c186a380ef24c4c6e03a698881b9b2be1f14418fe6e9d30d0cc67a) |
| 35 | `CDMCDWOBCM…` | submitted | 26 | 20.547522 XLM | 2.3493695 USDC | 2.3568909 USDC | 0.114704 | 271.9 | 6112282 | 65 | 1 | `GDMP7MWD…` | [196110b1…](https://stellar.expert/explorer/testnet/tx/196110b1de6eed28d567fd37acfa423e2166748f7a2ed4153a584550d55bf0e3) |
| 36 | `CA3BYAUDPX…` | submitted | 41 | 20.4516762 XLM | 2.3190845 USDC | 2.3268809 USDC | 0.113775 | 350.7 | 6112285 | 80 | 1 | `GDEWY34N…` | [fb7c224b…](https://stellar.expert/explorer/testnet/tx/fb7c224bcf6fd1b0042c11f42e9bf7cb6f7c5cb1f56b72577a4401271b5365c3) |
| 37 | `CBSRCVRPMB…` | submitted | 9 | 20.685258 XLM | 2.3877381 USDC | 2.3985335 USDC | 0.115954 | 165.9 | 6112278 | 45 | 1 | `GDMP7MWD…` | [92dbaa9f…](https://stellar.expert/explorer/testnet/tx/92dbaa9f979cd572b61409f90183c8da7c9c1b9bf92a56137555e9f7497eb0ce) |
| 38 | `CAE4I6FT25…` | submitted | 4 | 20.6566493 XLM | 2.3984221 USDC | 2.400047 USDC | 0.116188 | 146.1 | 6112277 | 40 | 1 | `GC62NYOS…` | [532a5e2e…](https://stellar.expert/explorer/testnet/tx/532a5e2eaab5dbe6fdc55e5acb39cdf0b1dfe89881f8998a5a7e409c5bd5e813) |
| 39 | `CDF63O6FU6…` | submitted | 21 | 20.3446963 XLM | 2.3336026 USDC | 2.3402136 USDC | 0.115028 | 244.4 | 6112280 | 55 | 1 | `GC62NYOS…` | [bdb20268…](https://stellar.expert/explorer/testnet/tx/bdb20268e419a612bbccb2d6cb0dbed51f17a35a56d8c56e5d8dfb8751a26563) |
| 40 | `CD6BNB475J…` | submitted | 29 | 34.1597294 XLM | 3.8960764 USDC | 3.9098061 USDC | 0.114457 | 292.9 | 6112283 | 70 | 1 | `GCGA2IDK…` | [4d4349de…](https://stellar.expert/explorer/testnet/tx/4d4349de964529a2c967e619da9c693bb8f2ec0a39d0bb272d53d45f49c5cdbd) |
| 41 | `CCK7WGSECE…` | submitted | 17 | 33.7546439 XLM | 3.8833825 USDC | 3.8989841 USDC | 0.115510 | 203.6 | 6112279 | 50 | 1 | `GCGA2IDK…` | [4dac4673…](https://stellar.expert/explorer/testnet/tx/4dac467327cdad83492cc79f383d7b2afa3fb40e9466319e3aeda69643531674) |
| 42 | `CAGJYQKWXE…` | submitted | 24 | 33.4925139 XLM | 3.8288739 USDC | 3.8461904 USDC | 0.114837 | 260.6 | 6112282 | 65 | 1 | `GDEWY34N…` | [64eff7ad…](https://stellar.expert/explorer/testnet/tx/64eff7adcb549df8158dab7b8e7dd664cbf6b5d77074ab8660a273157be1e16a) |
| 43 | `CDTIR656TT…` | submitted | 2 | 20.4312166 XLM | 2.3722539 USDC | 2.3790069 USDC | 0.116440 | 124.7 | 6112276 | 35 | 1 | `GAY37DGF…` | [74cde737…](https://stellar.expert/explorer/testnet/tx/74cde7377dfa29291c7b129a743631a5e33b48fafa4f92e0f1075124cd41ec40) |
| 44 | `CCJQRGQV2H…` | submitted | 28 | 20.4512335 XLM | 2.3383628 USDC | 2.3501134 USDC | 0.114913 | 254.2 | 6112282 | 65 | 1 | `GCGA2IDK…` | [4169dcab…](https://stellar.expert/explorer/testnet/tx/4169dcab707f7509ab2cac669a4210a8db7109270303b8f9048a13921da0dbdc) |
| 45 | `CDXOR37ZRY…` | submitted | 40 | 20.5598197 XLM | 2.3313442 USDC | 2.3360685 USDC | 0.113623 | 363.6 | 6112285 | 80 | 1 | `GDMP7MWD…` | [a3d70490…](https://stellar.expert/explorer/testnet/tx/a3d70490cbc1702abc44f5f7aad03bae51f7ceeef92fe55fa6f0ef2df8fffd33) |
| 46 | `CBKPAGKCMT…` | submitted | 25 | 20.564881 XLM | 2.3513538 USDC | 2.3576975 USDC | 0.114647 | 276.8 | 6112283 | 70 | 1 | `GC62NYOS…` | [e2cef345…](https://stellar.expert/explorer/testnet/tx/e2cef345a6275852065d38e861f554838f249faff54f3c69807056436b12e034) |
| 47 | `CAOKK43Y3E…` | submitted | 46 | 20.3654679 XLM | 2.3012702 USDC | 2.3074491 USDC | 0.113302 | 390.8 | 6112286 | 85 | 1 | `GAY37DGF…` | [1ab7c77e…](https://stellar.expert/explorer/testnet/tx/1ab7c77e13fa02a95896a9fc18d45e96402764cc3b9185c911ed11a56a707547) |
| 48 | `CCIBGLVB6P…` | submitted | 33 | 20.4882194 XLM | 2.3305565 USDC | 2.3422679 USDC | 0.114323 | 304.3 | 6112284 | 75 | 1 | `GAY37DGF…` | [5601b5a9…](https://stellar.expert/explorer/testnet/tx/5601b5a9e4827ded513af159abf1b1c50afc612d25d9f87a2227e378fb2171f3) |
| 49 | `CC7W7NXQRS…` | submitted | 12 | 20.286009 XLM | 2.3416634 USDC | 2.3510555 USDC | 0.115895 | 170.9 | 6112278 | 45 | 1 | `GCGA2IDK…` | [2da8550d…](https://stellar.expert/explorer/testnet/tx/2da8550d676eb7f20ce961672e8ea6f769b4e02653736ad0292db6c62995e612) |

