import { Stack } from 'expo-router';

export default function Layout() {
  return (
    <Stack initialRouteName="index" screenOptions={{ headerShown: false, contentStyle: { backgroundColor: '#100d1c' } }}>
      <Stack.Screen name="index" />
      <Stack.Screen name="auth" />
      <Stack.Screen name="admin" />
      <Stack.Screen name="wallet" />
    </Stack>
  );
}
