# Shree Krishna Exports (SKE) - stock API

| | |
|---|---|
| Protocol | SOAP 1.1 web service (.NET ASMX) |
| Endpoint | `https://skrishna.co/SkeApiWebservice/webservice.asmx` |
| WSDL | `https://skrishna.co/SkeApiWebservice/webservice.asmx?WSDL` (saved in `source/webservice.wsdl.xml`) |
| Help document | `https://skrishna.co/APIHelpDesk.pdf` (saved in `source/SKE_Stock_API_Help.pdf`) |
| Credential | one **Token** (an id issued by SKE) - set as `SHREE_KRISHNA_TOKEN` on the **Credentials** tab; never stored in these files |
| Namespace | `http://www.axoneinfotech.com/` |
| Rate limit | none stated |

## Methods

| Method | Parameters | Returns |
|---|---|---|
| `GetSearchDiamondWithoutPrameters_JSON` **(used by the hub)** | `Token` | the whole stock, as JSON text |
| `GetSearchDiamondWithoutPrameters_XML` | `Token` | the whole stock, as XML |
| `GetSearchDiamondWithoutPrameters_Dataset` | `Token` | the whole stock, as a .NET dataset |
| `GetSearchDiamond_JSON` / `_XML` / `_Dataset` | `Shape, Color, Clarity, Cut, Polish, Symm, Flour, Lab, FromSize, ToSize, FromLength, ToLength, FromWidth, ToWidth, FromHeight, ToHeight, FromTablePer, ToTablePer, FromDepthPer, ToDepthPer, Token` | stock that matches the filters; **blank filters return all stock** |

("Prameters" is the vendor's own spelling in the method name.)

The hub calls `GetSearchDiamondWithoutPrameters_JSON` with the Token. The reply is a SOAP message whose result element holds the JSON text; the hub unwraps and parses it automatically.

## Filter values (for the search methods)

| Parameter | Values |
|---|---|
| Shape | R round, CU cushion, OL oval lamour, MQ marquise, CB cushion brilliant, EM emerald, HR heart, PR princess, OV oval, PE pear, RD radiant, SQ square radiant, LR lamour, AS ascer, TR triangle, RO rose |
| Color | D, E, F, G, H, I, J, K, L, M, N, O, Z, O-P, Q-R, S-T, U-V, W-X, Y-Z, FANCY |
| Clarity | FL, IF, VVS1, VVS2, VS1, VS2, SI1, SI2, SI3, I1, I2, I3 |
| Cut | EX, VG, GD, FG, PO |
| Polish / Symmetry | EX, VG, GD, FA |
| Fluorescence (`Flour`) | N, F, VSL, MED, SL, VS, S |
| Lab | GIA, IGI |

## Notes

* The layout of the JSON rows is not described in the vendor's document. Run **auto-setup** once: it detects the fields and suggests the field mapping (check it, especially the price columns, before turning on a markup).
* Auto-setup reads the WSDL again and corrects names if the vendor changes them.
* The token in the vendor's e-mail identifies your account - keep it as private as a password, and ask the vendor to reissue it if it was shared.
