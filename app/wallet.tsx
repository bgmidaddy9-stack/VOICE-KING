import React,{useEffect,useState} from 'react';
import {View,Text,ScrollView,TouchableOpacity,StyleSheet,StatusBar,ActivityIndicator,Alert} from 'react-native';
import {router} from 'expo-router';
import * as SecureStore from 'expo-secure-store';
import RazorpayCheckout from 'react-native-razorpay';

const API='https://voice-king-api.onrender.com';
const gold='#F5C451',muted='#A9A1B8';
type Pack={coins:number;price_inr:number};
export default function Wallet(){
 const [token,setToken]=useState('');
 const [balance,setBalance]=useState(0);
 const [packs,setPacks]=useState<Pack[]>([]);
 const [busy,setBusy]=useState(false);
 const [loading,setLoading]=useState(true);
 const [message,setMessage]=useState('');
 async function load(t:string){
  const headers={Authorization:'Bearer '+t};
  const [w,p]=await Promise.all([fetch(API+'/api/wallet',{headers}),fetch(API+'/api/payments/coin-packs',{headers})]);
  if(w.status===401||p.status===401)throw new Error('Session expire ho gaya. Dobara sign in karo.');
  const wd=await w.json().catch(()=>({})),pd=await p.json().catch(()=>({}));
  if(!w.ok||!p.ok)throw new Error(wd.error||pd.error||'Wallet load nahi hua.');
  setBalance(Number(wd.coinBalance||0));setPacks(Array.isArray(pd.packs)?pd.packs:[]);
 }
 useEffect(()=>{(async()=>{try{const t=await SecureStore.getItemAsync('vk_session_token');if(!t){setMessage('Wallet use karne ke liye pehle sign in karo.');return;}setToken(t);await load(t);}catch(e:any){setMessage(e.message||'Wallet load nahi hua.');}finally{setLoading(false);}})();},[]);
 async function buy(pack:Pack){
  if(!token){router.push('/auth' as any);return;}
  if(busy)return;
  setBusy(true);setMessage('');
  try{
   const orderResponse=await fetch(API+'/api/payments/razorpay/order',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({coins:pack.coins})});
   const order=await orderResponse.json().catch(()=>({}));
   if(!orderResponse.ok)throw new Error(order.error||'Payment order create nahi hua.');
   const checkout:any=await RazorpayCheckout.open({key:order.keyId,amount:String(order.amount),currency:order.currency,order_id:order.orderId,name:'VOICE KING',description:order.description,theme:{color:'#8B5CF6'}});
   const verifyResponse=await fetch(API+'/api/payments/razorpay/verify',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({razorpay_order_id:checkout.razorpay_order_id,razorpay_payment_id:checkout.razorpay_payment_id,razorpay_signature:checkout.razorpay_signature})});
   const verified=await verifyResponse.json().catch(()=>({}));
   if(!verifyResponse.ok)throw new Error(verified.error||'Payment verification pending. Coins abhi credit nahi hue.');
   await load(token);setMessage(pack.coins+' coins wallet mein add ho gaye!');
  }catch(e:any){
   const desc=String(e?.description||e?.message||'Payment cancel ya fail hua.');
   setMessage(desc);
  }finally{setBusy(false);}
 }
 return <View style={s.root}><StatusBar barStyle="light-content"/><ScrollView contentContainerStyle={s.content}>
  <TouchableOpacity onPress={()=>router.back()}><Text style={s.back}>‹  Back</Text></TouchableOpacity>
  <Text style={s.brand}>VOICE <Text style={{color:gold}}>KING</Text></Text><Text style={s.sub}>ROYAL COIN WALLET</Text>
  <View style={s.balance}><Text style={s.label}>YOUR COIN BALANCE</Text><Text style={s.amount}>🪙  {balance.toLocaleString('en-IN')}</Text><Text style={s.small}>Coins are credited only after server-side payment verification.</Text></View>
  <Text style={s.heading}>Choose a coin pack</Text>
  {loading?<ActivityIndicator color={gold} size="large"/>:packs.map((p,i)=><View key={String(p.coins)+'-'+i} style={s.pack}><View><Text style={s.coins}>🪙 {Number(p.coins).toLocaleString('en-IN')} Coins</Text><Text style={s.packSub}>Instant wallet top-up after verification</Text></View><TouchableOpacity disabled={busy||!token} onPress={()=>buy(p)} style={[s.buy,(busy||!token)&&{opacity:.55}]}><Text style={s.buyText}>₹{p.price_inr}  ·  Buy</Text></TouchableOpacity></View>)}
  {busy&&<View style={s.wait}><ActivityIndicator color={gold}/><Text style={s.small}>Secure payment process ho raha hai…</Text></View>}
  {!!message&&<Text style={s.message}>{message}</Text>}
  {!token&&!loading&&<TouchableOpacity style={s.signin} onPress={()=>router.push('/auth' as any)}><Text style={s.buyText}>Sign in to continue</Text></TouchableOpacity>}
  <Text style={s.foot}>Payments are processed securely by Razorpay. Never share your OTP, UPI PIN or card PIN.</Text>
 </ScrollView></View>;
}
const s=StyleSheet.create({root:{flex:1,backgroundColor:'#100d1c'},content:{padding:20,paddingTop:58,paddingBottom:50},back:{color:'#d9c6ff',fontSize:15,fontWeight:'800',marginBottom:22},brand:{fontSize:26,fontWeight:'900',letterSpacing:2,color:'#fff'},sub:{color:gold,fontSize:10,letterSpacing:3,marginTop:5,marginBottom:24},balance:{backgroundColor:'#26193a',borderWidth:1,borderColor:'#7654a5',borderRadius:22,padding:22,marginBottom:28},label:{color:gold,fontSize:10,fontWeight:'900',letterSpacing:2},amount:{color:'#fff',fontSize:32,fontWeight:'900',marginTop:12},small:{color:muted,fontSize:11,marginTop:8,lineHeight:17},heading:{color:'#fff',fontSize:19,fontWeight:'900',marginBottom:14},pack:{backgroundColor:'#1b1527',borderWidth:1,borderColor:'#382b49',borderRadius:17,padding:15,marginBottom:11,flexDirection:'row',alignItems:'center',justifyContent:'space-between',gap:10},coins:{color:'#fff',fontSize:16,fontWeight:'900'},packSub:{color:muted,fontSize:10,marginTop:5},buy:{backgroundColor:gold,paddingHorizontal:15,paddingVertical:11,borderRadius:12},buyText:{color:'#24172f',fontWeight:'900'},wait:{alignItems:'center',gap:10,marginTop:16},message:{color:gold,fontSize:12,textAlign:'center',marginTop:18,lineHeight:18},signin:{backgroundColor:gold,padding:15,borderRadius:12,alignItems:'center',marginTop:16},foot:{color:'#827990',fontSize:10,lineHeight:15,marginTop:28,textAlign:'center'}});
