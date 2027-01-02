import React from 'react';
import { View, Text, ScrollView, TouchableOpacity, StyleSheet, StatusBar } from 'react-native';
import { router } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';

const C = {
  bg: '#07050D', panel: '#130B20', panel2: '#1A0D2B',
  purple: '#9B20FF', purple2: '#6D16D9', gold: '#F4C95D',
  white: '#FFF9FF', muted: '#B7A7C8', line: '#54217A',
};

function Shortcut({ icon, label, onPress, hot = false }: { icon: keyof typeof Ionicons.glyphMap; label: string; onPress: () => void; hot?: boolean }) {
  return (
    <TouchableOpacity activeOpacity={0.82} style={s.shortcut} onPress={onPress}>
      {hot ? <View style={s.hot}><Text style={s.hotText}>HOT</Text></View> : null}
      <Ionicons name={icon} size={29} color={C.gold} />
      <Text style={s.shortcutLabel}>{label}</Text>
    </TouchableOpacity>
  );
}

function RoomCard({ title, subtitle, icon, tint, onPress }: { title: string; subtitle: string; icon: keyof typeof Ionicons.glyphMap; tint: string; onPress: () => void }) {
  return (
    <TouchableOpacity activeOpacity={0.86} style={s.roomCard} onPress={onPress}>
      <View style={[s.roomArt, { backgroundColor: tint }]}>
        <View style={s.livePill}><View style={s.liveDot} /><Text style={s.liveText}>LIVE</Text></View>
        <Ionicons name={icon} size={55} color="#F8D9FF" />
        
      </View>
      <Text style={s.roomTitle}>{title}</Text>
      <Text style={s.roomSub}>{subtitle}</Text>
      <TouchableOpacity onPress={onPress} style={s.join}><Text style={s.joinText}>Join</Text><Ionicons name="chevron-forward" size={15} color="#FFF" /></TouchableOpacity>
    </TouchableOpacity>
  );
}

export default function Home() {
  const go = (path: string) => router.push(path as any);
  return (
    <View style={s.root}>
      <StatusBar barStyle="light-content" backgroundColor={C.bg} />
      <View style={s.header}>
        <View style={s.brandMark}><Ionicons name="crown" size={25} color={C.gold} /></View>
        <View style={s.brandBlock}>
          <Text style={s.brand}>VOICE <Text style={{ color: C.gold }}>KING</Text></Text>
          <Text style={s.tagline}>TALK  •  CONNECT  •  ENJOY</Text>
        </View>
        <TouchableOpacity style={s.headerIcon} onPress={() => go('/rooms')}><Ionicons name="search" size={23} color={C.white} /></TouchableOpacity>
        <TouchableOpacity style={s.headerIcon} onPress={() => go('/vip')}><Ionicons name="trophy" size={23} color={C.gold} /></TouchableOpacity>
        <TouchableOpacity style={s.headerIcon} onPress={() => go('/messages')}><Ionicons name="notifications-outline" size={23} color={C.white} /></TouchableOpacity>
      </View>

      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={s.content}>
        <View style={s.hero}>
          <View style={s.heroOrb1} /><View style={s.heroOrb2} />
          <View style={s.heroCopy}>
            <Text style={s.heroEyebrow}>✦ THE ROYAL VOICE COMMUNITY ✦</Text>
            <Text style={s.heroTitle}>VOICE <Text style={{ color: C.gold }}>KING</Text></Text>
            <Text style={s.heroSub}>Your voice. Your people. Your kingdom.</Text>
            <TouchableOpacity style={s.heroButton} onPress={() => go('/rooms')}>
              <Text style={s.heroButtonText}>EXPLORE LIVE ROOMS</Text><Ionicons name="arrow-forward" size={16} color="#170A20" />
            </TouchableOpacity>
          </View>
          <View style={s.heroCrown}><Ionicons name="crown" size={76} color={C.gold} /></View>
          <Text style={s.heroBottom}>ROYAL LIVE VOICE EXPERIENCE</Text>
        </View>

        <TouchableOpacity style={s.notice} onPress={() => go('/messages')}>
          <Ionicons name="volume-high" size={20} color={C.gold} />
          <Text style={s.noticeText}>Welcome to Voice King  👑  Talk Freely • Make Friends • Enjoy More...</Text>
          <Ionicons name="chevron-forward" size={18} color={C.gold} />
        </TouchableOpacity>

        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.categoryRow}>
          {['Hot','Live','Popular','Gaming','Music','Friends'].map((item, index) => (
            <TouchableOpacity key={item} onPress={() => go('/rooms')} style={[s.categoryChip, index === 0 && s.categoryActive]}>
              <Text style={[s.categoryText, index === 0 && s.categoryTextActive]}>{item === 'Hot' ? '🔥 ' : ''}{item}</Text>
            </TouchableOpacity>
          ))}
        </ScrollView>

        <View style={s.shortcuts}>
          <Shortcut icon="diamond" label="VIP" hot onPress={() => go('/vip')} />
          <Shortcut icon="gift" label="Gifts" onPress={() => go('/rooms')} />
          <Shortcut icon="people" label="Family" onPress={() => go('/friends')} />
          <Shortcut icon="podium" label="Ranking" onPress={() => go('/leaderboard')} />
          <Shortcut icon="game-controller" label="Games" onPress={() => go('/games')} />
          <Shortcut icon="wallet" label="Wallet" onPress={() => go('/wallet')} />
        </View>

        <View style={s.sectionHead}>
          <Text style={s.sectionTitle}>✨ Featured Communities</Text>
          <TouchableOpacity onPress={() => go('/rooms')}><Text style={s.seeAll}>See All  ›</Text></TouchableOpacity>
        </View>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.roomRow}>
          <RoomCard title="Royal Voice" subtitle="Talk • Chill • Enjoy" icon="flame" tint="#43105F" onPress={() => go('/rooms')} />
          <RoomCard title="Friends Room" subtitle="Make New Friends" icon="heart" tint="#4B174F" onPress={() => go('/rooms')} />
          <RoomCard title="KINGDOM" subtitle="Only Real Friends" icon="crown" tint="#26105A" onPress={() => go('/rooms')} />
        </ScrollView>

        <View style={s.sectionHead}>
          <Text style={s.sectionTitle}>🎮 Lucky Games</Text>
          <TouchableOpacity onPress={() => go('/games')}><Text style={s.seeAll}>Explore  ›</Text></TouchableOpacity>
        </View>
        <View style={s.games}>
          {[
            { name: 'Lucky77 Pro', icon: 'sparkles' as const, color: '#6B1B32' },
            { name: 'GreedyBaby', icon: 'happy' as const, color: '#6A2B51' },
            { name: 'LuckyFruit', icon: 'nutrition' as const, color: '#8A3A1D' },
            { name: 'GiftWheel', icon: 'sync-circle' as const, color: '#6B3D16' },
          ].map(game => (
            <TouchableOpacity key={game.name} style={[s.gameCard, { backgroundColor: game.color }]} onPress={() => go('/games')}>
              <Ionicons name={game.icon} size={27} color="#FFF0B9" />
              <Text style={s.gameName}>{game.name}</Text><Text style={s.gameSub}>Open catalogue</Text>
            </TouchableOpacity>
          ))}
        </View>
      </ScrollView>

      <View style={s.bottomNav}>
        <TouchableOpacity style={s.navItem} onPress={() => {}}><Ionicons name="home" size={22} color={C.purple} /><Text style={[s.navText, { color: C.white }]}>Home</Text></TouchableOpacity>
        <TouchableOpacity style={s.navItem} onPress={() => go('/rooms')}><Ionicons name="mic-outline" size={22} color={C.muted} /><Text style={s.navText}>Rooms</Text></TouchableOpacity>
        <TouchableOpacity style={s.micButton} onPress={() => go('/rooms')}><Ionicons name="mic" size={27} color="#FFF" /></TouchableOpacity>
        <TouchableOpacity style={s.navItem} onPress={() => go('/messages')}><Ionicons name="chatbubble-ellipses" size={22} color={C.muted} /><Text style={s.navText}>Chat</Text></TouchableOpacity>
        <TouchableOpacity style={s.navItem} onPress={() => go('/profile')}><Ionicons name="person" size={22} color={C.muted} /><Text style={s.navText}>Profile</Text></TouchableOpacity>
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: C.bg },
  header: { paddingTop: 48, paddingHorizontal: 13, paddingBottom: 13, flexDirection: 'row', alignItems: 'center', backgroundColor: '#0C0713' },
  brandMark: { width: 39, height: 39, borderRadius: 20, borderWidth: 1, borderColor: C.line, backgroundColor: '#241039', alignItems: 'center', justifyContent: 'center' },
  brandBlock: { marginLeft: 8, flex: 1 },
  brand: { color: C.white, fontSize: 20, fontWeight: '900', letterSpacing: 1.1 },
  tagline: { color: C.muted, fontSize: 7, letterSpacing: 1.2, marginTop: 2 },
  headerIcon: { width: 32, alignItems: 'center', marginLeft: 5 },
  content: { paddingHorizontal: 14, paddingTop: 8, paddingBottom: 112 },
  hero: { minHeight: 190, borderRadius: 22, borderWidth: 1, borderColor: '#A12BFF', backgroundColor: '#210B37', overflow: 'hidden', padding: 17, justifyContent: 'center', marginBottom: 13 },
  heroOrb1: { position: 'absolute', width: 180, height: 180, borderRadius: 90, right: -48, top: -55, backgroundColor: '#7620B5', opacity: 0.45 },
  heroOrb2: { position: 'absolute', width: 110, height: 110, borderRadius: 55, right: 50, bottom: -75, backgroundColor: '#C12DFF', opacity: 0.2 },
  heroCopy: { width: '75%' },
  heroEyebrow: { color: C.gold, fontSize: 8, fontWeight: '900', letterSpacing: 1 },
  heroTitle: { color: C.white, fontSize: 30, fontWeight: '900', marginTop: 9, letterSpacing: 0.5 },
  heroSub: { color: '#E4CFF5', fontSize: 11, marginTop: 4 },
  heroButton: { alignSelf: 'flex-start', marginTop: 14, backgroundColor: C.gold, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 9, flexDirection: 'row', alignItems: 'center', gap: 7 },
  heroButtonText: { color: '#1A0B20', fontWeight: '900', fontSize: 9, letterSpacing: 0.5 },
  heroCrown: { position: 'absolute', right: 14, top: 47, transform: [{ rotate: '-10deg' }], opacity: 0.95 },
  heroBottom: { position: 'absolute', right: 13, bottom: 12, color: '#E2B8FF', fontSize: 7, letterSpacing: 0.7 },
  notice: { minHeight: 43, borderRadius: 22, borderWidth: 1, borderColor: C.line, backgroundColor: '#160C22', flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, gap: 8, marginBottom: 14 },
  noticeText: { color: C.white, fontSize: 9, flex: 1 },
  categoryRow: { gap: 8, paddingBottom: 15, paddingTop: 1 },
  categoryChip: { paddingHorizontal: 15, paddingVertical: 9, borderRadius: 18, backgroundColor: '#191321', borderWidth: 1, borderColor: '#45304F' },
  categoryActive: { backgroundColor: '#8B25D1', borderColor: '#C77AFF' },
  categoryText: { color: '#C5B7D0', fontSize: 10, fontWeight: '800' },
  categoryTextActive: { color: '#FFFFFF' },
  shortcuts: { flexDirection: 'row', justifyContent: 'space-between', gap: 6, marginBottom: 20 },
  shortcut: { flex: 1, minHeight: 83, backgroundColor: C.panel, borderRadius: 15, borderWidth: 1, borderColor: '#43205C', alignItems: 'center', justifyContent: 'center', paddingTop: 9, paddingBottom: 7 },
  shortcutLabel: { color: C.white, fontWeight: '800', fontSize: 9, marginTop: 6 },
  hot: { position: 'absolute', top: -6, right: -3, backgroundColor: '#F02D52', borderRadius: 8, paddingHorizontal: 5, paddingVertical: 2 },
  hotText: { color: '#FFF', fontSize: 7, fontWeight: '900' },
  sectionHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 },
  sectionTitle: { color: C.white, fontSize: 16, fontWeight: '900' },
  seeAll: { color: C.gold, fontWeight: '800', fontSize: 10 },
  roomRow: { gap: 10, paddingBottom: 18 },
  roomCard: { width: 176, backgroundColor: '#140B1D', borderRadius: 17, borderWidth: 1, borderColor: '#8E22C9', padding: 8 },
  roomArt: { height: 112, borderRadius: 12, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  livePill: { position: 'absolute', top: 7, left: 7, backgroundColor: '#F12A7C', borderRadius: 9, paddingHorizontal: 7, paddingVertical: 4, flexDirection: 'row', alignItems: 'center', gap: 4 },
  liveDot: { width: 5, height: 5, borderRadius: 3, backgroundColor: '#FFF' },
  liveText: { color: '#FFF', fontSize: 8, fontWeight: '900' },
  listenerPill: { position: 'absolute', right: 7, bottom: 7, backgroundColor: '#100A18', borderRadius: 10, paddingHorizontal: 7, paddingVertical: 4, flexDirection: 'row', alignItems: 'center', gap: 4 },
  listenerText: { color: '#FFF', fontSize: 9, fontWeight: '800' },
  roomTitle: { color: C.white, fontSize: 12, fontWeight: '900', marginTop: 8 },
  roomSub: { color: C.muted, fontSize: 9, marginTop: 3 },
  join: { alignSelf: 'flex-end', marginTop: 7, backgroundColor: C.purple2, borderRadius: 12, paddingHorizontal: 10, paddingVertical: 6, flexDirection: 'row', alignItems: 'center', gap: 3 },
  joinText: { color: '#FFF', fontSize: 9, fontWeight: '900' },
  games: { flexDirection: 'row', gap: 8, marginBottom: 12 },
  gameCard: { flex: 1, minHeight: 88, borderRadius: 13, borderWidth: 1, borderColor: '#70418B', alignItems: 'center', justifyContent: 'center', paddingVertical: 9 },
  gameName: { color: '#FFF1A8', fontWeight: '900', fontSize: 10, marginTop: 6 },
  gameSub: { color: '#FFF', fontSize: 8, marginTop: 1 },
  bottomNav: { position: 'absolute', left: 0, right: 0, bottom: 0, height: 76, backgroundColor: '#100A18', borderTopWidth: 1, borderColor: '#45205D', flexDirection: 'row', alignItems: 'center', justifyContent: 'space-around', paddingBottom: 8 },
  navItem: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 3 },
  navText: { color: C.muted, fontSize: 9, fontWeight: '700' },
  micButton: { width: 58, height: 58, borderRadius: 29, backgroundColor: C.purple, borderWidth: 3, borderColor: '#D58AFF', alignItems: 'center', justifyContent: 'center', marginTop: -25, shadowColor: C.purple, shadowOpacity: 0.75, shadowRadius: 12, elevation: 12 },
});
