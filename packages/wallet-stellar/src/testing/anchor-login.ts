import { array } from '@stellar/js-xdr';
import { Address, authorizeEntry, Keypair, Networks, StrKey, xdr } from '@stellar/stellar-sdk';

const vector = array(xdr.SorobanAuthorizationEntry.schema, 3);
export function readEntries(encoded: string) {
  return vector
    .decode(Buffer.from(encoded, 'base64'))
    .map((wire) => xdr.SorobanAuthorizationEntry.fromXdrObject(wire));
}
export function encodeEntries(entries: xdr.SorobanAuthorizationEntry[]) {
  return Buffer.from(vector.encode(entries.map((entry) => entry.toXdrObject()))).toString('base64');
}

const contract = () => StrKey.encodeContract(crypto.getRandomValues(new Uint8Array(32)));

export function loginFixture(account = contract(), clientDomain = 'wallet.example') {
  const client = Keypair.random();
  const server = Keypair.random();
  const domain = 'extmgxanchor.moneygram.com';
  const authContract = contract();
  const origin = 'https://' + domain;
  const endpoint = origin + '/stellarsepservice/sep45/auth';
  const transfer = origin + '/stellarsepservice/sep24';
  const toml = [
    'NETWORK_PASSPHRASE = "' + Networks.TESTNET + '"',
    'SIGNING_KEY = "' + server.publicKey() + '"',
    'WEB_AUTH_FOR_CONTRACTS_ENDPOINT = "' + endpoint + '"',
    'WEB_AUTH_CONTRACT_ID = "' + authContract + '"',
    'TRANSFER_SERVER_SEP0024 = "' + transfer + '"',
  ].join('\n');
  const binding = {
    network: 'stellar-testnet' as const,
    account,
    clientDomain,
    anchorDomain: domain,
    webAuthContractId: authContract,
    clientSigningKey: client.publicKey(),
  };
  const credentials = [account, server.publicKey(), client.publicKey()];
  const ledger = 34560;
  async function challenge(
    options: {
      args?: Record<string, string>;
      contract?: string;
      method?: string;
      nested?: boolean;
      withoutClient?: boolean;
      expiration?: number;
      serverSigner?: Keypair;
      network?: string;
    } = {}
  ) {
    const args: Record<string, string> = {
      account,
      ...(!options.withoutClient
        ? { client_domain: clientDomain, client_domain_account: client.publicKey() }
        : {}),
      home_domain: domain,
      nonce: crypto.randomUUID(),
      web_auth_domain: domain,
      web_auth_domain_account: server.publicKey(),
      ...options.args,
    };
    const fn = xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({
        contractAddress: Address.fromString(options.contract ?? authContract).toScAddress(),
        functionName: options.method ?? 'web_auth_verify',
        args: [
          xdr.ScVal.scvMap(
            Object.keys(args)
              .sort()
              .map(
                (k) =>
                  new xdr.ScMapEntry({
                    key: xdr.ScVal.scvSymbol(k),
                    val: xdr.ScVal.scvString(args[k]!),
                  })
              )
          ),
        ],
      })
    );
    const entries = credentials.slice(0, options.withoutClient ? 2 : 3).map(
      (address, i) =>
        new xdr.SorobanAuthorizationEntry({
          credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
            new xdr.SorobanAddressCredentials({
              address: Address.fromString(address).toScAddress(),
              nonce: BigInt(i + 1),
              signatureExpirationLedger: 0,
              signature: xdr.ScVal.scvVoid(),
            })
          ),
          rootInvocation: new xdr.SorobanAuthorizedInvocation({
            function: fn,
            subInvocations: options.nested
              ? [new xdr.SorobanAuthorizedInvocation({ function: fn, subInvocations: [] })]
              : [],
          }),
        })
    );
    entries[1] = await authorizeEntry(
      entries[1]!,
      options.serverSigner ?? server,
      options.expiration ?? ledger + 40,
      options.network ?? Networks.TESTNET
    );
    return {
      authorization_entries: encodeEntries(entries.reverse()),
      network_passphrase: Networks.TESTNET,
    };
  }

  function simulation(includeUnrelated = false) {
    const keys = credentials.map((address, i) =>
      xdr.LedgerKey.contractData(
        new xdr.LedgerKeyContractData({
          contract: Address.fromString(address).toScAddress(),
          durability: xdr.ContractDataDurability.temporary,
          key: xdr.ScVal.scvLedgerKeyNonce(new xdr.ScNonceKey({ nonce: BigInt(i + 1) })),
        })
      )
    );
    if (includeUnrelated)
      keys.push(
        xdr.LedgerKey.contractData(
          new xdr.LedgerKeyContractData({
            contract: Address.fromString(account).toScAddress(),
            durability: xdr.ContractDataDurability.persistent,
            key: xdr.ScVal.scvSymbol('Balance'),
          })
        )
      );
    const data = new xdr.SorobanTransactionData({
      ext: xdr.SorobanTransactionDataExt.v0(),
      resourceFee: 0n,
      resources: new xdr.SorobanResources({
        footprint: new xdr.LedgerFootprint({ readWrite: keys, readOnly: [] }),
        instructions: 1,
        diskReadBytes: 0,
        writeBytes: 1,
      }),
    });
    return {
      latestLedger: ledger + 1,
      results: [{ xdr: xdr.ScVal.scvVoid().toXdr('base64') }],
      transactionData: data.toXdr('base64'),
    };
  }

  return {
    origin,
    transfer,
    server,
    client,
    domain,
    account,
    authContract,
    clientDomain,
    endpoint,
    ledger,
    challenge,
    simulation,
    binding,
    toml,
  };
}
