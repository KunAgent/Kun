// A short-lived TURN endpoint for the desktop migration smoke. Only this
// machine can authenticate, and allocations can reach only this machine.
package main

import (
	"fmt"
	"io"
	"log"
	"net"
	"os"

	"github.com/pion/turn/v4"
)

func main() {
	secret := os.Getenv("KUN_FIXTURE_TURN_SECRET")
	if secret == "" {
		log.Fatal("missing fixture credential")
	}
	addresses, err := net.InterfaceAddrs()
	if err != nil {
		log.Fatal(err)
	}
	local := map[string]bool{}
	var relay net.IP
	for _, address := range addresses {
		network, ok := address.(*net.IPNet)
		if !ok || network.IP.To4() == nil {
			continue
		}
		ip := network.IP
		local[ip.String()] = true
		if relay == nil && ip.IsGlobalUnicast() && !ip.IsLinkLocalUnicast() {
			relay = ip
		}
	}
	// In the isolated Linux test router only the two synthetic peers can use TURN.
	if os.Getenv("KUN_FIXTURE_ROUTER") == "1" && local["10.77.1.1"] {
		relay = net.ParseIP("10.77.1.1")
		for _, ip := range []string{"10.77.1.2", "10.77.2.2", "10.77.3.2"} {
			local[ip] = true
		}
	}
	if relay == nil {
		log.Fatal("no IPv4 interface for the local relay")
	}
	listener, err := net.ListenPacket("udp4", relay.String()+":0")
	if err != nil {
		log.Fatal(err)
	}
	const realm = "kun.test"
	server, err := turn.NewServer(turn.ServerConfig{
		Realm: realm,
		AuthHandler: func(user, requestedRealm string, source net.Addr) ([]byte, bool) {
			if user != "fixture" || requestedRealm != realm || !local[source.(*net.UDPAddr).IP.String()] {
				return nil, false
			}
			return turn.GenerateAuthKey(user, realm, secret), true
		},
		PacketConnConfigs: []turn.PacketConnConfig{{
			PacketConn:            listener,
			RelayAddressGenerator: &turn.RelayAddressGeneratorStatic{RelayAddress: relay, Address: relay.String()},
			PermissionHandler:     func(_ net.Addr, peer net.IP) bool { return local[peer.String()] },
		}},
	})
	if err != nil {
		log.Fatal(err)
	}
	defer server.Close()
	fmt.Println(listener.LocalAddr())
	_, _ = io.Copy(io.Discard, os.Stdin)
}
