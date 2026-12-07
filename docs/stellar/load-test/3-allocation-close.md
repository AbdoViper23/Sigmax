# Run 3: fair allocation, sequential submission (close)

Started 2026-12-06T19:13:04.679Z, finished 2026-12-06T19:18:05.648Z. testnet, factory `CCKUVEBZVESWSLUD2DSOOLS5FGBASH6IJLWTV3LUFZLHYFLKSNBQZ7OY`, pool `CDVB6O3WX24AAZ77SQRN52ABU4ECB66N36FG5BFVPTV54DPG3V6MOTOD`. 50 vaults, leader `GB4WD4GAGH2IX2MZI5MSTTI4AU5UPOMRZDTMWKYJMQ4LLY7LCHP6EEXD`, relayer `GAYYIQZWRTQEP4XMPRSVKSXXRI3ANCXDWOA4BX6YF2HG5H3M5TTQ2VDS`, code 2ddfdba+dirty.

Prices are USDC per XLM. Cost is the fill against the Reflector price read just before the commit, in bps: positive means worse for the vault (paid more on a buy, received less on a sell). Times are ledger close times, counted from the commit transaction's ledger.

## close signal `49f6c07f569291f3…`

| Metric | Value |
| --- | --- |
| Size | 10000 bps |
| Job | done |
| Commit | ledger 6112148, [91369c79…](https://stellar.expert/explorer/testnet/tx/91369c790ef8e9f4046233bafa961d1cdcf1369959bf0eb44dc6e6dba6a771ab) |
| Vaults | 50 in the fleet, 50 results in the job |
| Submitted / skipped / failed / missing | 50 / 0 / 0 / 0 |
| Plan | budget 1265.7781864 on CDVB6O3W…; skipped by the plan: none; shuffled order, at most 1 swap in flight |
| Skip reasons | none |
| Fail reasons | none |
| Commit to first fill | 20 s (ledger 6112152) |
| Commit to last fill | 290 s (ledger 6112206) |
| Ledgers spanned by fills | 55 |
| Wall time, commit to job end | 296 s |
| Total in | 1265.7781839 XLM |
| Total out | 145.5432558 USDC |
| Average fill price | 0.114983 |
| Fill price range | 0.113235 to 0.116758 |
| Cost vs oracle, median / worst | 263.0 / 401.1 bps |
| Market before | 9494.1313007 USDC / 80487.8270977 XLM; pool 0.117957, oracle 0.117967 USDC/XLM (pool -1 bps off); ledger 6112147 |
| Market after | 9348.5880449 USDC / 81747.2763904 XLM; pool 0.114360, oracle 0.117847 USDC/XLM (pool -296 bps off); ledger 6112206 |

### Per vault (close)

| # | Vault | Status | Order | In | Min out | Out | Price | Cost bps | Ledger | +s | Tries | Channel | Tx or reason |
| ---: | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |
| 0 | `CBCVNXUMFA…` | submitted | 41 | 45.907169 XLM | 5.1963329 USDC | 5.2224452 USDC | 0.113761 | 356.6 | 6112197 | 245 | 1 |  | [b1630291…](https://stellar.expert/explorer/testnet/tx/b16302918dc70248996edaf7ae43c44a6d5e71751de83eb38fcc06895259c153) |
| 1 | `CDWUPWZE3V…` | submitted | 22 | 45.8130257 XLM | 5.243572 USDC | 5.2699217 USDC | 0.115031 | 248.9 | 6112178 | 150 | 1 |  | [0d7a4be8…](https://stellar.expert/explorer/testnet/tx/0d7a4be8a2c6ed372e6fc6df70dbca71d38863043e29a2e8267b284d64ec97a7) |
| 2 | `CBDY7L3ZVZ…` | submitted | 21 | 45.623675 XLM | 5.2277481 USDC | 5.2540182 USDC | 0.115160 | 238.0 | 6112177 | 145 | 1 |  | [d932a96e…](https://stellar.expert/explorer/testnet/tx/d932a96e5131c874df1207cda45d6317c420475bf26b07cab0b9879b7ab1b56c) |
| 3 | `CDMGSTBPKF…` | submitted | 3 | 45.2331219 XLM | 5.2433545 USDC | 5.2697031 USDC | 0.116501 | 124.3 | 6112156 | 40 | 1 |  | [5f1ed7ad…](https://stellar.expert/explorer/testnet/tx/5f1ed7adf4b328d57283f6dd4ac413a2b758a3d71c21af8b51d542a8956987d3) |
| 4 | `CB4KOTC5FG…` | submitted | 25 | 45.036632 XLM | 5.1454017 USDC | 5.171258 USDC | 0.114823 | 266.5 | 6112181 | 165 | 1 |  | [e75b28c0…](https://stellar.expert/explorer/testnet/tx/e75b28c0da733a672b84c1c4cea99f04999396536bd1b5b6d82acf86f397ca60) |
| 5 | `CAGYIRVRFK…` | submitted | 34 | 44.6296502 XLM | 5.0715662 USDC | 5.0970515 USDC | 0.114208 | 318.7 | 6112190 | 210 | 1 |  | [5db952d7…](https://stellar.expert/explorer/testnet/tx/5db952d7dfc96735d5237da3c9a0a0f87a90c1a2ababe990da74e0a0af609736) |
| 6 | `CC6HC4YQDB…` | submitted | 24 | 14.2630983 XLM | 1.6307288 USDC | 1.6389235 USDC | 0.114907 | 259.4 | 6112180 | 160 | 1 |  | [591ded50…](https://stellar.expert/explorer/testnet/tx/591ded509a3798fba6be717009ccaf690fe518dcc31e582c45ef7b0dc7812ad1) |
| 7 | `CAIRK2TQ7G…` | submitted | 40 | 14.1547598 XLM | 1.6033784 USDC | 1.6114356 USDC | 0.113844 | 349.5 | 6112196 | 240 | 1 |  | [20db01b3…](https://stellar.expert/explorer/testnet/tx/20db01b396e61f283471f9c8d928033f774493bcb241b074564f7d55e219714f) |
| 8 | `CBFTDDFJYA…` | submitted | 1 | 14.0370082 XLM | 1.6301652 USDC | 1.638357 USDC | 0.116717 | 106.0 | 6112154 | 30 | 1 |  | [81d8b183…](https://stellar.expert/explorer/testnet/tx/81d8b183810c9018874c36e6de1c18da1e0bba044bcf593c582f977dabfe9b47) |
| 9 | `CCFT4XIP3O…` | submitted | 49 | 14.0051493 XLM | 1.5779483 USDC | 1.5858777 USDC | 0.113235 | 401.1 | 6112206 | 290 | 1 |  | [dcc7df7c…](https://stellar.expert/explorer/testnet/tx/dcc7df7cf1435fc8b11b7d3b718e7943e192b10c8f0a79e4cb387bf34b6c778f) |
| 10 | `CBFKH724II…` | submitted | 27 | 45.5349956 XLM | 5.1947938 USDC | 5.2208983 USDC | 0.114657 | 280.6 | 6112183 | 175 | 1 |  | [d2eab9c9…](https://stellar.expert/explorer/testnet/tx/d2eab9c946c214829ecf3639549ab8b3ccce4130d91ca5dbb96f81b0cac42191) |
| 11 | `CB54RDR7OA…` | submitted | 16 | 45.2742614 XLM | 5.2046373 USDC | 5.2307913 USDC | 0.115536 | 206.1 | 6112172 | 120 | 1 |  | [01d4f817…](https://stellar.expert/explorer/testnet/tx/01d4f8176d81d092f72a6157025cec36064ed25a91801177d151cd4a5ba36035) |
| 12 | `CCSP4XT6XO…` | submitted | 31 | 44.857017 XLM | 5.1065029 USDC | 5.1321638 USDC | 0.114412 | 301.4 | 6112187 | 195 | 1 |  | [e5ac6e71…](https://stellar.expert/explorer/testnet/tx/e5ac6e718a2982680cd2044f81ec1f35ae8d2f5abe0369147ed118d5eb1a2591) |
| 13 | `CC6BTC55AL…` | submitted | 33 | 14.068976 XLM | 1.5998953 USDC | 1.607935 USDC | 0.114289 | 311.8 | 6112189 | 205 | 1 |  | [cb28b2e8…](https://stellar.expert/explorer/testnet/tx/cb28b2e845024bd7dede53c1144de54751d9ebe087f405fd2656d243bdc087bc) |
| 14 | `CC6SOEDGNL…` | submitted | 17 | 14.0210652 XLM | 1.6106599 USDC | 1.6187537 USDC | 0.115452 | 213.2 | 6112173 | 125 | 1 |  | [d3c47873…](https://stellar.expert/explorer/testnet/tx/d3c47873480861deb408426592b83f85c1d889c224d70e55250cda09fcc97b23) |
| 15 | `CB7AG5QY4B…` | submitted | 36 | 14.3396777 XLM | 1.6277854 USDC | 1.6359653 USDC | 0.114087 | 328.9 | 6112192 | 220 | 1 |  | [e94b1f63…](https://stellar.expert/explorer/testnet/tx/e94b1f63f2f794e1d946151fecd2960b55424a678858d9d6b4b4e045366301e8) |
| 16 | `CDH6AXQU3L…` | submitted | 42 | 14.1925374 XLM | 1.6053083 USDC | 1.6133752 USDC | 0.113678 | 363.6 | 6112198 | 250 | 1 |  | [6b34c0b7…](https://stellar.expert/explorer/testnet/tx/6b34c0b75ed8a74688172c501944b1c71600befde144da37960850388bb23a6b) |
| 17 | `CCSZYKZY5D…` | submitted | 23 | 14.1817283 XLM | 1.6219898 USDC | 1.6301406 USDC | 0.114947 | 256.1 | 6112179 | 155 | 1 |  | [e4340bf6…](https://stellar.expert/explorer/testnet/tx/e4340bf66a7b647f98a5d45f72eee4f8cdbae0bb0e53481383a31087cb11ffad) |
| 18 | `CD42PQEJEW…` | submitted | 7 | 14.143994 XLM | 1.6353806 USDC | 1.6435986 USDC | 0.116205 | 149.4 | 6112161 | 65 | 1 |  | [a263b980…](https://stellar.expert/explorer/testnet/tx/a263b98031aafcb069d7e4b1b277cbde992d8af912ad014a25eec96a7676578e) |
| 19 | `CBOHPP55K3…` | submitted | 20 | 14.047652 XLM | 1.6108127 USDC | 1.6189073 USDC | 0.115244 | 230.8 | 6112176 | 140 | 1 |  | [a28ee35f…](https://stellar.expert/explorer/testnet/tx/a28ee35f6b6c1d685f84cfc2591c469f3988e93b0a270839d884716cc02e24a0) |
| 20 | `CDN64WW6YQ…` | submitted | 2 | 45.5671824 XLM | 5.2879904 USDC | 5.3145633 USDC | 0.116631 | 113.2 | 6112155 | 35 | 1 |  | [4b78c94b…](https://stellar.expert/explorer/testnet/tx/4b78c94b42c56a4dc4be6749f2efaeeec2f04b9bb441eb31666d9c9d816f154c) |
| 21 | `CBB4XDA27G…` | submitted | 18 | 45.2150645 XLM | 5.1902837 USDC | 5.2163656 USDC | 0.115368 | 220.3 | 6112174 | 130 | 1 |  | [ee26478c…](https://stellar.expert/explorer/testnet/tx/ee26478ca9e9c2cbefebb28f8aaa0b65d30ed414d106e1040cd54cf64bc1637f) |
| 22 | `CB6QIBH7CW…` | submitted | 45 | 45.0874992 XLM | 5.0926137 USDC | 5.1182048 USDC | 0.113517 | 377.2 | 6112201 | 265 | 1 |  | [c374541e…](https://stellar.expert/explorer/testnet/tx/c374541e5513ca8a649677c40cbbbe85d024f413107b2a44e87e2df802f372e2) |
| 23 | `CCEXQMZIGM…` | submitted | 47 | 44.7988923 XLM | 5.0527806 USDC | 5.0781715 USDC | 0.113355 | 391.0 | 6112204 | 280 | 1 |  | [508e7276…](https://stellar.expert/explorer/testnet/tx/508e72767b604830ec0f00bd60339d15d4910d118521911bff025594ffd31fb2) |
| 24 | `CAKAEVTWNA…` | submitted | 46 | 13.9259754 XLM | 1.5718033 USDC | 1.5797019 USDC | 0.113436 | 384.1 | 6112203 | 275 | 1 |  | [34be05c1…](https://stellar.expert/explorer/testnet/tx/34be05c1f832e2834e7f11d416e58143e390b2cca2629a1ae6f4d50dc42f3dc0) |
| 25 | `CBCJAN2ABW…` | submitted | 43 | 14.2958427 XLM | 1.6164328 USDC | 1.6245556 USDC | 0.113638 | 367.0 | 6112199 | 255 | 1 |  | [b2efc4e9…](https://stellar.expert/explorer/testnet/tx/b2efc4e9f7d5c0cd0a25cc0a691b420f8c0b0baaedcefe63d41f98b16ae53ad6) |
| 26 | `CDOX5MZBNX…` | submitted | 9 | 14.2358973 XLM | 1.6436281 USDC | 1.6518876 USDC | 0.116037 | 163.6 | 6112163 | 75 | 1 |  | [7bc2903a…](https://stellar.expert/explorer/testnet/tx/7bc2903a116bb0df6ccd4fdb2e76b96f459c5cebe3e0c0677c3941c8a87add4f) |
| 27 | `CA6RJNBHJ5…` | submitted | 30 | 14.3067826 XLM | 1.6298528 USDC | 1.6380431 USDC | 0.114494 | 294.4 | 6112186 | 190 | 1 |  | [57494f80…](https://stellar.expert/explorer/testnet/tx/57494f805e333ea71617aa9f1a839db8c7a23b4b3e6ac59a6b08acf982e3f726) |
| 28 | `CCNZS43F4L…` | submitted | 39 | 13.9733989 XLM | 1.5833769 USDC | 1.5913336 USDC | 0.113883 | 346.2 | 6112195 | 235 | 1 |  | [ea81abff…](https://stellar.expert/explorer/testnet/tx/ea81abff26d11cb8b49607ba607c05626ac627c45b11175a1c9c2cceadedfdbb) |
| 29 | `CDJQZJR7ZV…` | submitted | 35 | 13.9945538 XLM | 1.589157 USDC | 1.5971428 USDC | 0.114126 | 325.6 | 6112191 | 215 | 1 |  | [1b9acc3d…](https://stellar.expert/explorer/testnet/tx/1b9acc3dfb385aba9cd211beb34e208e2753b4251a5cd5c3156f8374f6c4ab30) |
| 30 | `CCMTWBCZXG…` | submitted | 10 | 45.4740102 XLM | 5.2464285 USDC | 5.2727925 USDC | 0.115952 | 170.8 | 6112164 | 80 | 1 |  | [2b17773a…](https://stellar.expert/explorer/testnet/tx/2b17773ae09143e4cc1801d1c04164d06ed09321f74c0c01c4f1b28b2110debe) |
| 31 | `CCWBGTNZ4S…` | submitted | 37 | 44.8106665 XLM | 5.0830759 USDC | 5.108619 USDC | 0.114005 | 335.9 | 6112193 | 225 | 1 |  | [c33fd020…](https://stellar.expert/explorer/testnet/tx/c33fd02059939e3055d6b7a6fcda5cb13dffe6662229a4b6e8d1a08f42027987) |
| 32 | `CDAIKNG6G5…` | submitted | 14 | 14.2033587 XLM | 1.6345452 USDC | 1.642759 USDC | 0.115660 | 195.6 | 6112170 | 110 | 1 |  | [09b0c187…](https://stellar.expert/explorer/testnet/tx/09b0c187c7be8ba2ca2f10692a16122e29a6fc2ad0d92a601d3c7e09737a7edd) |
| 33 | `CCD5Y6QNVN…` | submitted | 11 | 13.9522919 XLM | 1.6085276 USDC | 1.6166107 USDC | 0.115867 | 178.0 | 6112165 | 85 | 1 |  | [ade8d79d…](https://stellar.expert/explorer/testnet/tx/ade8d79dab2c71eb6d839b380890dc9ebf4bee22c25969cbbd1f0e716f479d5d) |
| 34 | `CC6ROEF3LP…` | submitted | 29 | 14.2467683 XLM | 1.6235818 USDC | 1.6317406 USDC | 0.114534 | 291.0 | 6112185 | 185 | 1 |  | [a4022bac…](https://stellar.expert/explorer/testnet/tx/a4022bacf7bac86205926f0507c8375db0b624d6f2bd7c0c95207744ae841c49) |
| 35 | `CDMCDWOBCM…` | submitted | 48 | 13.9839703 XLM | 1.5760977 USDC | 1.5840178 USDC | 0.113274 | 397.8 | 6112205 | 285 | 1 |  | [0e389567…](https://stellar.expert/explorer/testnet/tx/0e3895676c39fa91d448b28c191afd1b717c8462a37a978fca79d904ae05955d) |
| 36 | `CA3BYAUDPX…` | submitted | 12 | 13.9417564 XLM | 1.6067625 USDC | 1.6148367 USDC | 0.115827 | 181.4 | 6112168 | 100 | 2 |  | [c06ad7b1…](https://stellar.expert/explorer/testnet/tx/c06ad7b13746ef9db76ab724141e223cd39a8f655a6eecb4bda8a2fa0df4970c) |
| 37 | `CBSRCVRPMB…` | submitted | 4 | 14.2250387 XLM | 1.6477362 USDC | 1.6560163 USDC | 0.116416 | 131.5 | 6112157 | 45 | 1 |  | [0199671f…](https://stellar.expert/explorer/testnet/tx/0199671fd9952e4ef58f341dcd66fbde2a07120630db7586421adb1d9cd736f5) |
| 38 | `CAE4I6FT25…` | submitted | 5 | 14.0796563 XLM | 1.6303277 USDC | 1.6385204 USDC | 0.116375 | 135.0 | 6112158 | 50 | 1 |  | [a254bd73…](https://stellar.expert/explorer/testnet/tx/a254bd7347b65fcae8420969e3ae8869b65d242822ec84a0fb9bea9216b8de41) |
| 39 | `CDF63O6FU6…` | submitted | 15 | 14.1064101 XLM | 1.6228243 USDC | 1.6309792 USDC | 0.115620 | 199.0 | 6112171 | 115 | 1 |  | [cc0a4ae8…](https://stellar.expert/explorer/testnet/tx/cc0a4ae8af922d67a0045ebbc94cbfd8c3bce33d21d55d4e4d785dd97128ac2c) |
| 40 | `CD6BNB475J…` | submitted | 6 | 45.4026089 XLM | 5.2534696 USDC | 5.279869 USDC | 0.116290 | 142.2 | 6112159 | 55 | 1 |  | [49a9c92e…](https://stellar.expert/explorer/testnet/tx/49a9c92e61a4c6a4e45ba78a8c28ff7b12f119c7d4ed122ed135151aadbf370f) |
| 41 | `CCK7WGSECE…` | submitted | 13 | 44.8539867 XLM | 5.1656167 USDC | 5.1915746 USDC | 0.115744 | 188.5 | 6112169 | 105 | 1 |  | [c2483e24…](https://stellar.expert/explorer/testnet/tx/c2483e24f74984ce5612f748fcdc7131b7cf396418a0b463e0314d576dc52338) |
| 42 | `CAGJYQKWXE…` | submitted | 8 | 44.6150533 XLM | 5.1548355 USDC | 5.1807392 USDC | 0.116121 | 156.5 | 6112162 | 70 | 1 |  | [730f31ea…](https://stellar.expert/explorer/testnet/tx/730f31eac0252bb6105c96c2b3ce308bcd009c53511ab119ecc09243137c9310) |
| 43 | `CDTIR656TT…` | submitted | 19 | 14.1709317 XLM | 1.6255108 USDC | 1.6336792 USDC | 0.115284 | 227.5 | 6112175 | 135 | 1 |  | [0298e6e0…](https://stellar.expert/explorer/testnet/tx/0298e6e09126196f603411516400718cec1676de3bad9a138e24cd97b8a1e9fe) |
| 44 | `CCJQRGQV2H…` | submitted | 32 | 14.2849154 XLM | 1.6250136 USDC | 1.6331795 USDC | 0.114329 | 308.4 | 6112188 | 200 | 1 |  | [116cd6c3…](https://stellar.expert/explorer/testnet/tx/116cd6c31c6f38663b33f76e671aa5eefa8a04ff12c5d51e2e6ccec6e69d0425) |
| 45 | `CDXOR37ZRY…` | submitted | 26 | 14.0903486 XLM | 1.6086469 USDC | 1.6167306 USDC | 0.114740 | 273.5 | 6112182 | 170 | 1 |  | [4bcc33de…](https://stellar.expert/explorer/testnet/tx/4bcc33dee43c462286fc014214b632881851dc99e3d1cd36eda0f809955cb085) |
| 46 | `CBKPAGKCMT…` | submitted | 0 | 14.1224991 XLM | 1.6406631 USDC | 1.6489077 USDC | 0.116758 | 102.5 | 6112152 | 20 | 1 |  | [60289057…](https://stellar.expert/explorer/testnet/tx/60289057b767c9d021aa1a3e7e1e89bf1575b2eea55cd7cb62d3dcf8861cca64) |
| 47 | `CAOKK43Y3E…` | submitted | 44 | 14.2141925 XLM | 1.6066434 USDC | 1.614717 USDC | 0.113599 | 370.3 | 6112200 | 260 | 1 |  | [15194132…](https://stellar.expert/explorer/testnet/tx/15194132b1b7c59e3da8636b5669f3455fec119797a9979aef742ec573d04761) |
| 48 | `CCIBGLVB6P…` | submitted | 38 | 14.3232159 XLM | 1.6235753 USDC | 1.631734 USDC | 0.113922 | 342.9 | 6112194 | 230 | 1 |  | [f7bc854c…](https://stellar.expert/explorer/testnet/tx/f7bc854c400631df269a83c7f1e0046c2b9d27ee223eb1e256e42299424df7a5) |
| 49 | `CC7W7NXQRS…` | submitted | 28 | 13.9102213 XLM | 1.5857736 USDC | 1.5937424 USDC | 0.114573 | 287.7 | 6112184 | 180 | 1 |  | [07014707…](https://stellar.expert/explorer/testnet/tx/07014707d3cca6a196ebccc60ded7c1149d9d20c274679d33ba8a922afe55da7) |

