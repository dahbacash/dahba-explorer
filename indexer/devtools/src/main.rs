//! Test helper for the Dahba explorer. Test networks only.
//!
//!   dahba-devtools mining-key <devnet|simnet>            a mining key nobody can spend from
//!   dahba-devtools keypair <devnet|simnet>               secret (hex) and its public address
//!   dahba-devtools mine <ws url> <address> <blocks>      simnet only (no proof of work there)
//!   dahba-devtools send <ws url> <secret hex> <amount in DAH> <to address> [<to address>...]
//!   dahba-devtools wallet <devnet|simnet> new                          a seed phrase for a throwaway wallet
//!   dahba-devtools wallet <devnet|simnet> keys <phrase file>           its mining key, public and private address
//!   dahba-devtools wallet <devnet|simnet> balance <phrase file> <ws url>
//!   dahba-devtools wallet simnet mine <phrase file> <ws url> <blocks>   mines to the wallet (no proof of work on simnet)
//!   dahba-devtools wallet simnet mine-side <phrase file> <ws url>       two blocks on the same parents: one ends up beside the chain
//!   dahba-devtools wallet <devnet|simnet> pay <phrase file> <ws url> <public|private> <amount in DAH> <address|self>
//!       pays from the wallet's public or private funds; `self` is its own address on the other side

use dahba_wallet::{Source, State, Wallet, format_amount, new_phrase, parse_amount};
use kaspa_addresses::{Address, Prefix, Version, encode_body};
use kaspa_consensus_core::{
    constants::TX_VERSION,
    network::NetworkType,
    sign::sign,
    subnets::SUBNETWORK_ID_NATIVE,
    tx::{ComputeCommit, MutableTransaction, Transaction, TransactionInput, TransactionOutpoint, TransactionOutput, UtxoEntry},
};
use kaspa_rpc_core::api::rpc::RpcApi;
use kaspa_txscript::pay_to_address_script;
use kaspa_wrpc_client::{KaspaRpcClient, WrpcEncoding, prelude::*};
use secp256k1::Keypair;
use std::{io::Read, time::Duration};

const SOMPI: u64 = 100_000_000;
const FEE: u64 = 2_000_000; // 0.02 DAH, far above the minimum for these small transactions

fn random_bytes<const N: usize>() -> [u8; N] {
    let mut bytes = [0u8; N];
    std::fs::File::open("/dev/urandom").unwrap().read_exact(&mut bytes).unwrap();
    bytes
}

fn net(word: &str) -> (Prefix, &'static str) {
    match word {
        "devnet" => (Prefix::Devnet, "dahbaminedev"),
        "simnet" => (Prefix::Simnet, "dahbaminesim"),
        other => panic!("test networks only (devnet, simnet), not {other}"),
    }
}

async fn connect(url: &str) -> KaspaRpcClient {
    let client = KaspaRpcClient::new_with_args(WrpcEncoding::Borsh, Some(url), None, None, None).unwrap();
    client
        .connect(Some(ConnectOptions {
            block_async_connect: true,
            strategy: ConnectStrategy::Fallback,
            url: None,
            connect_timeout: Some(Duration::from_secs(5)),
            retry_interval: None,
        }))
        .await
        .unwrap();
    client
}

#[tokio::main]
async fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let arg = |i: usize| args.get(i).unwrap_or_else(|| panic!("missing argument {i}")).as_str();
    match arg(0) {
        "mining-key" => {
            // 64 bytes: a diversifier key and a small non-zero scalar. Valid, and nobody holds its spending key.
            let (_, word) = net(arg(1));
            let mut raw = [0u8; 64];
            raw[..32].copy_from_slice(&random_bytes::<32>());
            raw[32] = 7;
            println!("{word}1{}", encode_body(word, &raw));
        }
        "keypair" => {
            let (prefix, _) = net(arg(1));
            let secret = random_bytes::<32>();
            let key = Keypair::from_seckey_slice(secp256k1::SECP256K1, &secret).unwrap();
            let address = Address::new(prefix, Version::PubKey, &key.x_only_public_key().0.serialize());
            println!("{} {}", hex::encode(secret), address);
        }
        "mine" => {
            let client = connect(arg(1)).await;
            let address = Address::try_from(arg(2)).unwrap();
            let blocks: usize = arg(3).parse().unwrap();
            for _ in 0..blocks {
                let template = client.get_block_template(address.clone(), vec![]).await.unwrap();
                client.submit_block(template.block, false).await.unwrap();
            }
            println!("mined {blocks}");
        }
        "send" => {
            let client = connect(arg(1)).await;
            let secret = hex::decode(arg(2)).unwrap();
            let key = Keypair::from_seckey_slice(secp256k1::SECP256K1, &secret).unwrap();
            let amount = (arg(3).parse::<f64>().unwrap() * SOMPI as f64) as u64;
            let to: Vec<Address> = args[4..].iter().map(|a| Address::try_from(a.as_str()).unwrap()).collect();
            let server = client.get_server_info().await.unwrap();
            let prefix = Prefix::from(server.network_id.network_type);
            let from = Address::new(prefix, Version::PubKey, &key.x_only_public_key().0.serialize());
            let info = client.get_block_dag_info().await.unwrap();
            let need = amount * to.len() as u64 + FEE;
            let mut picked: Vec<(TransactionOutpoint, UtxoEntry)> = vec![];
            let mut total = 0u64;
            let mut entries = client.get_utxos_by_addresses(vec![from.clone()]).await.unwrap();
            entries.sort_by_key(|e| e.utxo_entry.block_daa_score);
            for entry in entries {
                let utxo: UtxoEntry = entry.utxo_entry.into();
                // leave coinbase outputs alone until well past maturity
                if utxo.is_coinbase && utxo.block_daa_score + 2_000 > info.virtual_daa_score {
                    continue;
                }
                total += utxo.amount;
                picked.push((entry.outpoint.into(), utxo));
                if total >= need || picked.len() >= 80 {
                    break;
                }
            }
            assert!(total >= need, "{from} has {total} spendable sompi, needs {need}");
            let inputs = picked
                .iter()
                .map(|(outpoint, _)| TransactionInput {
                    previous_outpoint: *outpoint,
                    signature_script: vec![],
                    sequence: 0,
                    compute_commit: ComputeCommit::SigopCount(1.into()),
                })
                .collect();
            let mut outputs: Vec<TransactionOutput> = to
                .iter()
                .map(|a| TransactionOutput { value: amount, script_public_key: pay_to_address_script(a), covenant: None })
                .collect();
            if total > need {
                outputs.push(TransactionOutput { value: total - need, script_public_key: pay_to_address_script(&from), covenant: None });
            }
            let tx = Transaction::new_non_finalized(TX_VERSION, inputs, outputs, 0, SUBNETWORK_ID_NATIVE, 0, vec![]);
            let tx = MutableTransaction::with_entries(tx, picked.into_iter().map(|(_, entry)| entry).collect());
            let mut signed = sign(tx, key).tx;
            signed.finalize();
            let id = client.submit_transaction((&signed).into(), false).await.unwrap();
            println!("{id}");
        }
        "wallet" => {
            let network = match arg(1) {
                "devnet" => NetworkType::Devnet,
                "simnet" => NetworkType::Simnet,
                other => panic!("test networks only (devnet, simnet), not {other}"),
            };
            if arg(2) == "new" {
                println!("{}", new_phrase(12).unwrap());
                return;
            }
            let phrase = std::fs::read_to_string(arg(3)).unwrap();
            let mut wallet = Wallet::new(phrase.trim(), network, State::default()).unwrap();
            match arg(2) {
                "keys" => {
                    println!("mining-key {}", wallet.mining_key());
                    println!("public {}", wallet.public_address());
                    println!("private {}", wallet.private_address());
                }
                "balance" => {
                    let client = connect(arg(4)).await;
                    wallet.sync(&client).await.unwrap();
                    let b = wallet.balance();
                    println!(
                        "public {} (spendable {}) private {} (spendable {}, {} pieces)",
                        format_amount(b.public),
                        format_amount(b.public_spendable),
                        format_amount(b.private),
                        format_amount(b.private_spendable),
                        wallet.private_pieces()
                    );
                }
                "mine" => {
                    // Every block names a new private address of the wallet, as the app's miner does
                    assert!(network == NetworkType::Simnet, "mining without proof of work is for simnet");
                    let client = connect(arg(4)).await;
                    let blocks: usize = arg(5).parse().unwrap();
                    let rewards = wallet.reward_addresses();
                    for _ in 0..blocks {
                        let template = client.get_block_template(rewards.next(), vec![]).await.unwrap();
                        client.submit_block(template.block, false).await.unwrap();
                    }
                    println!("mined {blocks}");
                }
                "mine-side" => {
                    // Both templates are asked for before either block is sent, as two miners at the same moment would
                    assert!(network == NetworkType::Simnet, "mining without proof of work is for simnet");
                    let client = connect(arg(4)).await;
                    let rewards = wallet.reward_addresses();
                    let first = client.get_block_template(rewards.next(), vec![]).await.unwrap();
                    let second = client.get_block_template(rewards.next(), vec![]).await.unwrap();
                    client.submit_block(first.block, false).await.unwrap();
                    client.submit_block(second.block, false).await.unwrap();
                    println!("mined 2 side by side");
                }
                "pay" => {
                    let client = connect(arg(4)).await;
                    wallet.sync(&client).await.unwrap();
                    let source = match arg(5) {
                        "public" => Source::Public,
                        "private" => Source::Private,
                        other => panic!("public or private, not {other}"),
                    };
                    let amount = parse_amount(arg(6)).unwrap();
                    let destination =
                        if arg(7) == "self" { wallet.own_destination(source) } else { wallet.parse_destination(arg(7)).unwrap() };
                    let feerate = client.get_fee_estimate().await.unwrap().priority_bucket.feerate;
                    let plan = wallet.plan(source, destination, amount, feerate).unwrap();
                    let id = wallet.send(&client, &plan).await.unwrap();
                    println!("{id} fee {}", format_amount(plan.fee));
                }
                other => panic!("unknown wallet command {other}"),
            }
        }
        other => panic!("unknown command {other}"),
    }
}
